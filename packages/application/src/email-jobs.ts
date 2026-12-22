import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { attempt, failure, type EdgeEnv } from "@tx-agent-kit/runtime";
import { findLifecycleCampaign, isLifecycleCampaignId } from "@tx-agent-kit/email";
import { Effect, Schema } from "effect";
import { CampaignStepSchema } from "@tx-agent-kit/email/api";
import { renderLifecycleStep } from "./lifecycle-jobs";

const decodeCampaignSteps = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(CampaignStepSchema)),
);
const EMAIL_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

/**
 * Opt-out links, added only to the outgoing message: the token is a bearer secret and
 * `email_sends` rows are readable through the preview API. The headers follow RFC 8058,
 * so mail clients can POST the one-click URL without a session or page visit.
 */
const unsubscribeLinks = (env: EdgeEnv, tenantId: string, token: string) => {
  const tenant = encodeURIComponent(tenantId);
  const secret = encodeURIComponent(token);
  const url = (path: string) => new URL(path, env.APP_URL).toString();
  return {
    pageUrl: url(`/unsubscribe/${secret}?org=${tenant}`),
    headers: {
      "List-Unsubscribe": `<${url(`/api/unsubscribe/${tenant}/${secret}`)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
};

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
    let skipped = 0;
    for (const email of results) {
      const preference = yield* attempt(() =>
        database
          .prepare(
            "SELECT token, unsubscribed_at FROM email_preferences WHERE tenant_id = ? AND recipient = ?",
          )
          .bind(email.tenant_id, email.recipient)
          .first<{ token: string; unsubscribed_at: number | null }>(),
      );
      if (preference && preference.unsubscribed_at !== null) {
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
      if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
        skipped++;
        continue;
      }
      const optOut =
        preference && unsubscribeLinks(env, email.tenant_id, preference.token);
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
            ...(optOut
              ? {
                  text: `${email.body}\n\nUnsubscribe: ${optOut.pageUrl}`,
                  headers: optOut.headers,
                }
              : { text: email.body }),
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
    if (skipped > 0)
      yield* Effect.logWarning(
        "Email delivery is not configured; pending sends are held",
        { skipped },
      );
    return { sent, skipped };
  });
/** Lifecycle nudges to one person stay at least this far apart, across campaigns. */
const LIFECYCLE_GAP_MS = 24 * 60 * 60 * 1000;

/** Every campaign email needs a working opt-out, so create the recipient's token before queueing. */
const ensureUnsubscribeToken = (
  database: DatabaseBinding,
  tenantId: string,
  recipient: string,
) =>
  attempt(() =>
    database
      .prepare(
        "INSERT INTO email_preferences (id, tenant_id, recipient, token) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .bind(crypto.randomUUID(), tenantId, recipient, crypto.randomUUID())
      .run(),
  );

interface DueEnrollment {
  readonly id: string;
  readonly tenant_id: string;
  readonly campaign_id: string;
  readonly recipient: string;
  readonly step: number;
  readonly steps:
    | string
    | { delayMs: number; subject: string; body: string }[]
    | null;
}

/** Resolve the due step, or null when the enrollment has nothing left to send. */
const resolveDueStep = (env: EdgeEnv, row: DueEnrollment) =>
  Effect.gen(function* () {
    if (isLifecycleCampaignId(row.campaign_id)) {
      const campaign = findLifecycleCampaign(row.campaign_id);
      if (!campaign) return null;
      const content = yield* renderLifecycleStep(
        env,
        row.tenant_id,
        row.recipient,
        campaign,
        row.step,
      );
      return (
        content && {
          ...content,
          nextDelayMs: campaign.steps[row.step + 1]?.delayMs,
          spaced: (campaign.steps[row.step]?.delayMs ?? 0) > 0,
        }
      );
    }
    const steps =
      typeof row.steps === "string"
        ? yield* decodeCampaignSteps(row.steps).pipe(Effect.orDie)
        : (row.steps ?? []);
    const current = steps[row.step];
    return (
      current && {
        subject: current.subject,
        body: current.body,
        nextDelayMs: steps[row.step + 1]?.delayMs,
        spaced: false,
      }
    );
  });

const advanceEnrollment = (
  database: DatabaseBinding,
  env: EdgeEnv,
  row: DueEnrollment,
  now: number,
) =>
  Effect.gen(function* () {
    const step = yield* resolveDueStep(env, row);
    if (!step) {
      yield* attempt(() =>
        database
          .prepare(
            "UPDATE email_enrollments SET completed_at = ? WHERE id = ? AND tenant_id = ?",
          )
          .bind(now, row.id, row.tenant_id)
          .run(),
      );
      return;
    }
    if (step.spaced) {
      const previous = yield* attempt(() =>
        database
          .prepare(
            "SELECT created_at FROM email_sends WHERE tenant_id = ? AND recipient = ? AND id LIKE 'lifecycle:%' AND created_at > ? ORDER BY created_at DESC LIMIT 1",
          )
          .bind(row.tenant_id, row.recipient, now - LIFECYCLE_GAP_MS)
          .first<{ created_at: number }>(),
      );
      if (previous) {
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE email_enrollments SET next_step_at = ? WHERE id = ? AND tenant_id = ? AND step = ?",
            )
            .bind(
              Number(previous.created_at) + LIFECYCLE_GAP_MS,
              row.id,
              row.tenant_id,
              row.step,
            )
            .run(),
        );
        return;
      }
    }
    yield* ensureUnsubscribeToken(database, row.tenant_id, row.recipient);
    yield* attempt(() =>
      database.batch([
        database
          .prepare(
            "INSERT INTO email_sends (id, tenant_id, recipient, subject, body, status, created_at) SELECT ?, ?, ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM email_enrollments WHERE id = ? AND tenant_id = ? AND step = ? AND completed_at IS NULL) ON CONFLICT DO NOTHING",
          )
          .bind(
            `${row.id}:${row.step}`,
            row.tenant_id,
            row.recipient,
            step.subject,
            step.body,
            now,
            row.id,
            row.tenant_id,
            row.step,
          ),
        database
          .prepare(
            "UPDATE email_enrollments SET step = ?, next_step_at = ?, completed_at = ? WHERE id = ? AND tenant_id = ? AND step = ? AND completed_at IS NULL",
          )
          .bind(
            row.step + 1,
            now + (step.nextDelayMs ?? 0),
            step.nextDelayMs === undefined ? now : null,
            row.id,
            row.tenant_id,
            row.step,
          ),
      ]),
    );
  });

/** Advance due enrollments. One failing recipient is logged and retried without blocking the rest. */
export const sweepCampaigns = (database: DatabaseBinding, env: EdgeEnv) =>
  Effect.gen(function* () {
    const now = Date.now();
    const { results } = yield* attempt(() =>
      database
        .prepare(
          "SELECT e.id, e.tenant_id, e.campaign_id, e.recipient, e.step, c.steps FROM email_enrollments e LEFT JOIN email_campaigns c ON c.id = e.campaign_id AND c.tenant_id = e.tenant_id WHERE e.completed_at IS NULL AND c.cancelled_at IS NULL AND e.next_step_at <= ? ORDER BY e.next_step_at, e.id LIMIT 50",
        )
        .bind(now)
        .all<DueEnrollment>(),
    );
    let advanced = 0;
    for (const row of results) {
      advanced += yield* advanceEnrollment(database, env, row, now).pipe(
        Effect.as(1),
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("Campaign step failed; will retry", {
            enrollmentId: row.id,
            tenantId: row.tenant_id,
            code: error.code,
          }).pipe(Effect.as(0)),
        ),
      );
    }
    return { advanced };
  });
