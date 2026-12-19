import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { attempt, failure, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
const EMAIL_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

export const sendPendingEmails = (
  database: DatabaseBinding,
  env: EdgeEnv,
  tenantId?: string,
) =>
  Effect.gen(function* () {
    const query = tenantId
      ? database
          .prepare(
            "SELECT id, tenant_id, recipient, subject, body, created_at FROM email_sends WHERE tenant_id = ? AND status = 'pending' ORDER BY created_at, id LIMIT 50",
          )
          .bind(tenantId)
      : database.prepare(
          "SELECT id, tenant_id, recipient, subject, body, created_at FROM email_sends WHERE status = 'pending' ORDER BY created_at, id LIMIT 50",
        );
    const { results } = yield* attempt(() =>
      query.all<{
        id: string;
        tenant_id: string;
        recipient: string;
        subject: string;
        body: string;
        created_at: number;
      }>(),
    );
    let sent = 0;
    for (const email of results) {
      const suppressed = yield* attempt(() =>
        database
          .prepare(
            "SELECT id FROM email_preferences WHERE tenant_id = ? AND recipient = ? AND unsubscribed_at IS NOT NULL",
          )
          .bind(email.tenant_id, email.recipient)
          .first(),
      );
      if (suppressed) {
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE email_sends SET status = 'suppressed' WHERE id = ? AND tenant_id = ?",
            )
            .bind(email.id, email.tenant_id)
            .run(),
        );
        continue;
      }
      if (
        env.ENVIRONMENT === "local" &&
        (env.LOCAL_EXTERNAL_EFFECTS !== "true" || !env.RESEND_API_KEY)
      ) {
        yield* Effect.logInfo("Local email preview", {
          to: email.recipient,
          subject: email.subject,
          body: email.body,
        });
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE email_sends SET status = 'sent', provider_id = 'local-preview', sent_at = ? WHERE id = ? AND tenant_id = ?",
            )
            .bind(Date.now(), email.id, email.tenant_id)
            .run(),
        );
        sent++;
        continue;
      }
      if (!env.RESEND_API_KEY || !env.EMAIL_FROM)
        return yield* failure("invalid", "Resend is not configured");
      // Resend only retains idempotency keys for 24h. Transition expired rows out of pending so they cannot starve the shard.
      if (Date.now() - email.created_at > EMAIL_IDEMPOTENCY_WINDOW_MS) {
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE email_sends SET status = 'expired' WHERE id = ? AND tenant_id = ? AND status = 'pending'",
            )
            .bind(email.id, email.tenant_id)
            .run(),
        );
        yield* Effect.logError(
          "Email expired after idempotency window; requires reconciliation",
          {
            id: email.id,
            tenantId: email.tenant_id,
          },
        );
        continue;
      }
      const response = yield* attempt(() =>
        fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
            "Idempotency-Key": email.id,
          },
          body: JSON.stringify({
            from: env.EMAIL_FROM,
            to: email.recipient,
            subject: email.subject,
            text: email.body,
          }),
        }),
      ).pipe(
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("Resend email delivery failed transiently; will retry", {
            id: email.id,
            tenantId: email.tenant_id,
            code: error.code,
          }).pipe(Effect.as(null)),
        ),
      );
      if (response === null) continue;
      if (!response.ok) {
        yield* Effect.promise(() =>
          response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
        );
        if (response.status === 401 || response.status === 403) {
          yield* Effect.logError(
            "Resend authentication failed; deferring remaining emails",
            {
              id: email.id,
              tenantId: email.tenant_id,
              status: response.status,
            },
          );
          break;
        }
        const isNonRetryableClientError =
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          response.status !== 409 &&
          response.status !== 429;
        if (isNonRetryableClientError) {
          yield* attempt(() =>
            database
              .prepare(
                "UPDATE email_sends SET status = 'failed' WHERE id = ? AND tenant_id = ? AND status = 'pending'",
              )
              .bind(email.id, email.tenant_id)
              .run(),
          );
          yield* Effect.logError("Resend rejected email permanently; marked failed", {
            id: email.id,
            tenantId: email.tenant_id,
            status: response.status,
          });
        } else {
          yield* Effect.logWarning("Resend returned retryable error; will retry", {
            id: email.id,
            tenantId: email.tenant_id,
            status: response.status,
          });
        }
        continue;
      }
      const result = yield* attempt(() => response.json()).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String })),
        ),
        Effect.mapError(() =>
          failure("unavailable", "Email provider returned an invalid response"),
        ),
        Effect.catchTag("DomainError", () =>
          Effect.logWarning(
            "Email provider returned an invalid response; will retry",
            {
              id: email.id,
              tenantId: email.tenant_id,
            },
          ).pipe(Effect.as(null)),
        ),
      );
      if (result === null) continue;
      yield* attempt(() =>
        database
          .prepare(
            "UPDATE email_sends SET status = 'sent', provider_id = ?, sent_at = ? WHERE id = ? AND tenant_id = ?",
          )
          .bind(result.id, Date.now(), email.id, email.tenant_id)
          .run(),
      );
      sent++;
    }
    return { sent };
  });
export const sweepCampaigns = (database: DatabaseBinding) =>
  Effect.gen(function* () {
    const now = Date.now();
    const { results } = yield* attempt(() =>
      database
        .prepare(
          "SELECT e.id, e.tenant_id, e.recipient, e.step, c.steps FROM email_enrollments e JOIN email_campaigns c ON c.id = e.campaign_id AND c.tenant_id = e.tenant_id WHERE e.completed_at IS NULL AND e.next_step_at <= ? LIMIT 50",
        )
        .bind(now)
        .all<{
          id: string;
          tenant_id: string;
          recipient: string;
          step: number;
          steps: string | { delayMs: number; subject: string; body: string }[];
        }>(),
    );
    for (const row of results) {
      const steps = (typeof row.steps === "string" ? JSON.parse(row.steps) : row.steps) as {
        delayMs: number;
        subject: string;
        body: string;
      }[];
      const current = steps[row.step];
      if (!current) {
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE email_enrollments SET completed_at = ? WHERE id = ? AND tenant_id = ?",
            )
            .bind(now, row.id, row.tenant_id)
            .run(),
        );
        continue;
      }
      yield* attempt(() =>
        database.batch([
          database
            .prepare(
              "INSERT INTO email_sends (id, tenant_id, recipient, subject, body, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT DO NOTHING",
            )
            .bind(
              `${row.id}:${row.step}`,
              row.tenant_id,
              row.recipient,
              current.subject,
              current.body,
              now,
            ),
          database
            .prepare(
              "UPDATE email_enrollments SET step = ?, next_step_at = ?, completed_at = ? WHERE id = ? AND tenant_id = ? AND step = ?",
            )
            .bind(
              row.step + 1,
              now + (steps[row.step + 1]?.delayMs ?? 0),
              row.step + 1 >= steps.length ? now : null,
              row.id,
              row.tenant_id,
              row.step,
            ),
        ]),
      );
    }
    return { advanced: results.length };
  });
