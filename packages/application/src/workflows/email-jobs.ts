import {
  dueEnrollments,
  ensureUnsubscribeToken,
  findLifecycleCampaign,
  finishEnrollment,
  isLifecycleCampaignId,
  lastLifecycleSendAt,
  pendingSends,
  postponeEnrollment,
  queueEnrollmentStep,
  recipientPreference,
  settleSend,
  type DueEnrollment,
} from "@domains/email";
import {
  attempt,
  captureServerException,
  failure,
  type DatabaseBinding,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { renderLifecycleStep } from "./lifecycle-jobs";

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
    const pending = yield* pendingSends(database, tenantId);
    let sent = 0;
    let dropped = 0;
    let skipped = 0;
    let reportedExpiry = false;
    for (const email of pending) {
      const preference = yield* recipientPreference(
        database,
        email.tenantId,
        email.recipient,
      );
      if (preference && preference.unsubscribedAt !== null) {
        yield* settleSend(database, email, { status: "suppressed" });
        dropped++;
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
        yield* settleSend(database, email, {
          status: "sent",
          providerId: "local-preview",
          sentAt: Date.now(),
        });
        sent++;
        continue;
      }
      // Resend only retains idempotency keys for 24h. Transition expired rows out of pending so they cannot starve the shard.
      if (Date.now() - email.createdAt > EMAIL_IDEMPOTENCY_WINDOW_MS) {
        yield* settleSend(database, email, { status: "expired" });
        dropped++;
        yield* Effect.logError(
          "Email expired after idempotency window; requires reconciliation",
          {
            id: email.id,
            tenantId: email.tenantId,
          },
        );
        // Reported at the first one, so an error later in this sweep cannot hide the loss.
        if (!reportedExpiry) {
          reportedExpiry = true;
          yield* Effect.promise(() =>
            captureServerException(env, {
              errorType: "EmailExpired",
              message: "Unsent email was dropped after 23 hours",
            }),
          );
        }
        continue;
      }
      if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
        skipped++;
        continue;
      }
      const optOut =
        preference && unsubscribeLinks(env, email.tenantId, preference.token);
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
            tenantId: email.tenantId,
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
              tenantId: email.tenantId,
              status: response.status,
            },
          );
          // Every other send would be rejected too, and this must not pass for a sweep that worked.
          return yield* failure("unavailable", "Resend rejected the API key");
        }
        const isNonRetryableClientError =
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          response.status !== 409 &&
          response.status !== 429;
        if (isNonRetryableClientError) {
          yield* settleSend(database, email, { status: "failed" });
          dropped++;
          yield* Effect.logError("Resend rejected email permanently; marked failed", {
            id: email.id,
            tenantId: email.tenantId,
            status: response.status,
          });
        } else {
          yield* Effect.logWarning("Resend returned retryable error; will retry", {
            id: email.id,
            tenantId: email.tenantId,
            status: response.status,
          });
        }
        continue;
      }
      const result = yield* attempt(() => response.text()).pipe(
        Effect.flatMap(
          Schema.decodeEffect(
            Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
          ),
        ),
        Effect.mapError(() =>
          failure("unavailable", "Email provider returned an invalid response"),
        ),
        Effect.catchTag("DomainError", () =>
          Effect.logWarning(
            "Email provider returned an invalid response; will retry",
            {
              id: email.id,
              tenantId: email.tenantId,
            },
          ).pipe(Effect.as(null)),
        ),
      );
      if (result === null) continue;
      yield* settleSend(database, email, {
        status: "sent",
        providerId: result.id,
        sentAt: Date.now(),
      });
      sent++;
    }
    if (skipped > 0)
      yield* Effect.logWarning(
        "Email delivery is not configured; pending sends are held",
        { skipped },
      );
    return { sent, dropped, skipped };
  });
/** Lifecycle nudges to one person stay at least this far apart, across campaigns. */
const LIFECYCLE_GAP_MS = 24 * 60 * 60 * 1000;

/** Resolve the due step, or null when the enrollment has nothing left to send. */
const resolveDueStep = (env: EdgeEnv, row: DueEnrollment) =>
  Effect.gen(function* () {
    if (isLifecycleCampaignId(row.campaignId)) {
      const campaign = findLifecycleCampaign(row.campaignId);
      if (!campaign) return null;
      const content = yield* renderLifecycleStep(
        env,
        row.tenantId,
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
    const current = row.steps?.[row.step];
    return (
      current && {
        subject: current.subject,
        body: current.body,
        nextDelayMs: row.steps?.[row.step + 1]?.delayMs,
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
    if (!step) return yield* finishEnrollment(database, row, now);
    if (step.spaced) {
      const lastSentAt = yield* lastLifecycleSendAt(
        database,
        row.tenantId,
        row.recipient,
        now - LIFECYCLE_GAP_MS,
      );
      if (lastSentAt !== undefined)
        return yield* postponeEnrollment(
          database,
          row,
          lastSentAt + LIFECYCLE_GAP_MS,
        );
    }
    yield* ensureUnsubscribeToken(database, row.tenantId, row.recipient);
    yield* queueEnrollmentStep(database, row, step, now, step.nextDelayMs);
  });

/** Advance due enrollments. One failing recipient is logged and retried without blocking the rest. */
export const sweepCampaigns = (database: DatabaseBinding, env: EdgeEnv) =>
  Effect.gen(function* () {
    const now = Date.now();
    const due = yield* dueEnrollments(database, now);
    let advanced = 0;
    for (const row of due) {
      advanced += yield* advanceEnrollment(database, env, row, now).pipe(
        Effect.as(1),
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("Campaign step failed; will retry", {
            enrollmentId: row.id,
            tenantId: row.tenantId,
            code: error.code,
          }).pipe(Effect.as(0)),
        ),
      );
    }
    return { advanced };
  });
