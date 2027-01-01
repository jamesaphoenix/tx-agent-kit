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
  sendWithResend,
  settleSend,
  type DueEnrollment,
} from "@domains/email";
import { failure, type DatabaseBinding, type AppEnv } from "@tx-agent-kit/runtime";
import { Console, Effect, Result } from "effect";
import { renderLifecycleStep } from "./lifecycle-jobs";

const EMAIL_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

/**
 * Opt-out links, added only to the outgoing message: the token is a bearer secret and
 * `email_sends` rows are readable through the preview API. The headers follow RFC 8058,
 * so mail clients can POST the one-click URL without a session or page visit.
 */
const unsubscribeLinks = (env: AppEnv, tenantId: string, token: string) => {
  const tenant = encodeURIComponent(tenantId);
  const secret = encodeURIComponent(token);
  const url = (path: string) => new URL(path, env.APP_URL).toString();
  return {
    pageUrl: url(`/unsubscribe?org=${tenant}&token=${secret}`),
    headers: {
      "List-Unsubscribe": `<${url(`/api/unsubscribe/${tenant}/${secret}`)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
};

type PendingSend = Effect.Success<ReturnType<typeof pendingSends>>[number];

type RecipientPreference = Effect.Success<ReturnType<typeof recipientPreference>>;
type ResendError = Effect.Error<ReturnType<typeof sendWithResend>>;

const handleResendFailure = (
  database: DatabaseBinding,
  email: PendingSend,
  error: ResendError,
) =>
  Effect.gen(function* () {
    if (error._tag === "EmailRefused") {
      const { status } = error;
      // Every other email would be rejected too, and this must not pass for a sweep that worked.
      if (status === 401 || status === 403)
        return yield* failure("unavailable", "Resend rejected the API key", error);
      if (status < 500 && ![408, 409, 429].includes(status)) {
        yield* settleSend(database, email, { status: "failed" });
        yield* Effect.logError("Resend refused an email for good", error);
        return "failed" as const;
      }
    }
    yield* Effect.logWarning("An email was not sent; the next sweep tries again", error);
    return "pending" as const;
  });

const deliverViaResend = (
  database: DatabaseBinding,
  env: AppEnv,
  email: PendingSend,
  preference: RecipientPreference,
) =>
  Effect.gen(function* () {
    const { RESEND_API_KEY: apiKey, EMAIL_FROM: from } = env;
    if (!apiKey || !from) return "held" as const;

    const optOut =
      preference && unsubscribeLinks(env, email.tenantId, preference.token);
    const answer = yield* Effect.result(
      sendWithResend(
        { apiKey, from },
        {
          key: email.id,
          to: email.recipient,
          subject: email.subject,
          ...(optOut
            ? {
                text: `${email.body}\n\nUnsubscribe: ${optOut.pageUrl}`,
                headers: optOut.headers,
              }
            : { text: email.body }),
        },
      ),
    );
    if (Result.isSuccess(answer)) {
      yield* settleSend(database, email, {
        status: "sent",
        providerId: answer.success,
        sentAt: Date.now(),
      });
      return "sent" as const;
    }
    return yield* handleResendFailure(database, email, answer.failure);
  });

/** Sends one email, or says what else became of it. An error means that no email can be sent. */
const sendEmail = (
  database: DatabaseBinding,
  env: AppEnv,
  email: PendingSend,
) =>
  Effect.gen(function* () {
    const preference = email.transactional
      ? undefined
      : yield* recipientPreference(database, email.tenantId, email.recipient);
    if (preference && preference.unsubscribedAt !== null) {
      yield* settleSend(database, email, { status: "suppressed" });
      return "suppressed" as const;
    }
    if (env.ENVIRONMENT === "local" && !env.RESEND_API_KEY) {
      yield* Console.log("Local email preview", {
        to: email.recipient,
        subject: email.subject,
        body: email.body,
      });
      yield* settleSend(database, email, {
        status: "sent",
        providerId: "local-preview",
        sentAt: Date.now(),
      });
      return "sent" as const;
    }
    // Resend forgets idempotency keys after 24 hours, so a later try could send the email twice.
    if (Date.now() - email.createdAt > EMAIL_IDEMPOTENCY_WINDOW_MS) {
      yield* settleSend(database, email, { status: "expired" });
      yield* Effect.logError("An email could not be sent for 23 hours and was dropped");
      return "expired" as const;
    }
    return yield* deliverViaResend(database, env, email, preference);
  }).pipe(
    Effect.annotateLogs({ emailId: email.id, tenantId: email.tenantId }),
  );

export const sendPendingEmails = (
  database: DatabaseBinding,
  env: AppEnv,
  tenantId?: string,
) =>
  Effect.gen(function* () {
    let sent = 0;
    let dropped = 0;
    let skipped = 0;
    for (const email of yield* pendingSends(database, tenantId)) {
      const outcome = yield* sendEmail(database, env, email);
      if (outcome === "sent") sent++;
      if (["suppressed", "expired", "failed"].includes(outcome)) dropped++;
      if (outcome === "held") skipped++;
    }
    if (skipped > 0)
      yield* Effect.logWarning(
        "Email delivery is not configured; pending sends are held",
      ).pipe(Effect.annotateLogs({ skipped }));
    return { sent, dropped, skipped };
  });

/** Lifecycle nudges to one person stay at least this far apart, across campaigns. */
const LIFECYCLE_GAP_MS = 24 * 60 * 60 * 1000;

/** Resolve the due step, or null when the enrollment has nothing left to send. */
const resolveDueStep = (env: AppEnv, row: DueEnrollment) =>
  Effect.gen(function* () {
    if (isLifecycleCampaignId(row.campaignId)) {
      const campaign = findLifecycleCampaign(row.campaignId);
      if (!campaign) return null;
      const content = yield* renderLifecycleStep(env, {
        tenantId: row.tenantId,
        recipient: row.recipient,
        campaign,
        stepIndex: row.step,
      });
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
  env: AppEnv,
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
    yield* queueEnrollmentStep(database, row, step, now);
  });

/** Advance due enrollments. One failing recipient is logged and retried without blocking the rest. */
export const sweepCampaigns = (database: DatabaseBinding, env: AppEnv) =>
  Effect.gen(function* () {
    const now = Date.now();
    const due = yield* dueEnrollments(database, now);
    let advanced = 0;
    for (const row of due) {
      advanced += yield* advanceEnrollment(database, env, row, now).pipe(
        Effect.as(1),
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("A campaign step failed; the next sweep tries again", error).pipe(
            Effect.annotateLogs({ enrollmentId: row.id, tenantId: row.tenantId }),
            Effect.as(0),
          ),
        ),
      );
    }
    return { advanced };
  });
