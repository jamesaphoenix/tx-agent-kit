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
import { Effect, Result, Schema } from "effect";
import { renderLifecycleStep } from "./lifecycle-jobs";

const EMAIL_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

const decodeResendAnswer = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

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

type PendingSend = Effect.Success<ReturnType<typeof pendingSends>>[number];

/** For what can pass: the email stays pending. */
const tryAgainLater = (reason: string, details: Record<string, string | number>) =>
  Effect.logWarning(`${reason}; the next sweep tries again`).pipe(
    Effect.annotateLogs(details),
    Effect.as("pending" as const),
  );

/** Sends one email, or says what else became of it. An error means that no email can be sent. */
const sendEmail = (
  database: DatabaseBinding,
  env: EdgeEnv,
  email: PendingSend,
) =>
  Effect.gen(function* () {
    const preference = yield* recipientPreference(
      database,
      email.tenantId,
      email.recipient,
    );
    if (preference && preference.unsubscribedAt !== null) {
      yield* settleSend(database, email, { status: "suppressed" });
      return "suppressed" as const;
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
      return "sent" as const;
    }
    // Resend forgets idempotency keys after 24 hours, so a later try could send the email twice.
    if (Date.now() - email.createdAt > EMAIL_IDEMPOTENCY_WINDOW_MS) {
      yield* settleSend(database, email, { status: "expired" });
      yield* Effect.logError("An email could not be sent for 23 hours and was dropped");
      return "expired" as const;
    }
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return "held" as const;

    const optOut =
      preference && unsubscribeLinks(env, email.tenantId, preference.token);
    const answer = yield* Effect.result(
      attempt(() =>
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
      ),
    );
    if (Result.isFailure(answer))
      return yield* tryAgainLater("Resend could not be reached", {
        "error.code": answer.failure.code,
      });
    const response = answer.success;
    const { status } = response;
    if (!response.ok) {
      yield* Effect.ignore(
        attempt(() => response.body?.cancel() ?? Promise.resolve()),
      );
      // Every other email would be rejected too, and this must not pass for a sweep that worked.
      if (status === 401 || status === 403)
        return yield* failure("unavailable", "Resend rejected the API key");
      if (status >= 500 || [408, 409, 429].includes(status))
        return yield* tryAgainLater("Resend did not take the email", { status });
      yield* settleSend(database, email, { status: "failed" });
      yield* Effect.logError("Resend rejected an email for good").pipe(
        Effect.annotateLogs({ status }),
      );
      return "failed" as const;
    }
    const sent = yield* Effect.result(
      attempt(() => response.text()).pipe(Effect.flatMap(decodeResendAnswer)),
    );
    if (Result.isFailure(sent))
      return yield* tryAgainLater("Resend gave an answer without an id", {
        status,
      });
    yield* settleSend(database, email, {
      status: "sent",
      providerId: sent.success.id,
      sentAt: Date.now(),
    });
    return "sent" as const;
  }).pipe(
    Effect.annotateLogs({ emailId: email.id, tenantId: email.tenantId }),
  );

export const sendPendingEmails = (
  database: DatabaseBinding,
  env: EdgeEnv,
  tenantId?: string,
) =>
  Effect.gen(function* () {
    let sent = 0;
    let dropped = 0;
    let skipped = 0;
    let reportedExpiry = false;
    for (const email of yield* pendingSends(database, tenantId)) {
      const outcome = yield* sendEmail(database, env, email);
      if (outcome === "sent") sent++;
      if (["suppressed", "expired", "failed"].includes(outcome)) dropped++;
      if (outcome === "held") skipped++;
      // Reported at the first one, so an error later in this sweep cannot hide the loss.
      if (outcome === "expired" && !reportedExpiry) {
        reportedExpiry = true;
        yield* Effect.promise(() =>
          captureServerException(env, {
            errorType: "EmailExpired",
            message: "Unsent email was dropped after 23 hours",
          }),
        );
      }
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
          Effect.logWarning("A campaign step failed; the next sweep tries again").pipe(
            Effect.annotateLogs({
              enrollmentId: row.id,
              tenantId: row.tenantId,
              "error.code": error.code,
            }),
            Effect.as(0),
          ),
        ),
      );
    }
    return { advanced };
  });
