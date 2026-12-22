import { Audit } from "@domains/audit";
import {
  Campaigns,
  Email,
  hasImmediateLifecycleEmail,
} from "@domains/email";
import { FeatureBoard } from "@domains/feature-board";
import { Organizations } from "@domains/organization";
import { Outbox } from "@domains/outbox";
import {
  failure,
  observe,
  type DomainError,
  type EdgeEnv,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { inControl, inTenant, withTenantLayer } from "../platform/context";
import { enabledModules } from "../platform/operation-access";
import { sendPendingEmails } from "./email-jobs";
import {
  captureDomainEvent,
  isOwner,
  lifecycleEnabled,
} from "./lifecycle-jobs";

export const supportedEvents = new Set([
  "feature.created",
  "feature.status_changed",
  "organization.created",
  "organization.deleted",
  "team.deleted",
  "billing.credits_purchased",
  "billing.credits_recharged",
  "billing.credits_refunded",
  "billing.credits_low_balance",
  "billing.usage_cap_warning",
  "billing.usage_cap_exceeded",
  "billing.payment_failed",
  "billing.dispute_created",
  "billing.dispute_resolved",
  "billing.subscription_cancelled",
  "billing.recharge_requires_action",
  "billing.welcome_credit_granted",
  "billing.subscription_started",
  "lifecycle.activated",
  "lifecycle.signed_up",
  "lifecycle.trial_started",
  "lifecycle.churned",
]);

export function loadDomainEvent(
  env: EdgeEnv,
  tenantId: string,
  eventId: string,
) {
  return Effect.gen(function* () {
    const [event] = yield* inTenant(
      env,
      tenantId,
      Effect.flatMap(Outbox, (s) => s.get(eventId)),
      Outbox.Live,
    );
    if (!event || !supportedEvents.has(event.type))
      return yield* failure("invalid", "Missing or unsupported domain event");
    return {
      id: event.id,
      traceContext: event.traceContext,
      type: event.type,
      featureId:
        typeof event.payload.featureId === "string"
          ? event.payload.featureId
          : null,
    };
  });
}

export function eventRecipients(
  env: EdgeEnv,
  tenantId: string,
  event: {
    type: string;
    featureId: string | null;
  },
) {
  return Effect.gen(function* () {
    const memberRows = yield* inControl(
      env,
      Organizations.use((s) =>
        // Billing news is for the people who can act on it, and none of them may miss it.
        event.type.startsWith("billing.")
          ? s.listAdministratorsWithUsers(tenantId)
          : s.listMembersWithUsers(tenantId, 100),
      ),
      Organizations.Live,
    );
    const members = memberRows.map((m) => ({
      id: m.userId,
      email: m.email,
      role: m.role,
    }));
    if (event.type !== "feature.status_changed") return members;
    if (!event.featureId)
      return yield* failure("invalid", "Invalid feature status event");
    const featureId = event.featureId;
    const voters = yield* inTenant(
      env,
      tenantId,
      FeatureBoard.use((s) => s.voters(featureId, 100)),
      FeatureBoard.Live,
    );
    const ids = new Set(voters.map((v) => v.userId));
    return members.filter((m) => ids.has(m.id));
  });
}

export function notifyEventRecipient(
  env: EdgeEnv,
  tenantId: string,
  event: {
    id: string;
    type: string;
  },
  recipient: {
    id: string;
    email: string;
    role?: string;
  },
) {
  // lifecycle.* events only drive campaigns; they are not news for the organization.
  if (event.type.startsWith("lifecycle.")) return Effect.void;
  // An owner already receives the written lifecycle email instead of this generic one.
  const hasLifecycleEmail =
    lifecycleEnabled(env) &&
    isOwner(recipient) &&
    hasImmediateLifecycleEmail(event.type);
  return inTenant(
    env,
    tenantId,
    Effect.gen(function* () {
      const title = event.type.replaceAll(".", ": ").replaceAll("_", " ");
      const audit = yield* Audit;
      const email = yield* Email;
      yield* audit.notify(event.id, recipient.id, title);
      if (hasLifecycleEmail) return;
      yield* email.enqueue(
        `${event.id}:${recipient.id}`,
        recipient.email,
        title,
        `Your organization has an update: ${title}.`,
      );
    }),
    Layer.mergeAll(Audit.Live, Email.Live),
  );
}

export function enrollEventCampaigns(
  env: EdgeEnv,
  tenantId: string,
  event: {
    type: string;
  },
  recipients: readonly {
    readonly email: string;
    readonly role?: string;
  }[],
) {
  return Effect.gen(function* () {
    const lifecycle = lifecycleEnabled(env)
      ? yield* inTenant(
          env,
          tenantId,
          Campaigns.use((s) =>
            s.applyLifecycleEvent(event.type, recipients.filter(isOwner)),
          ),
          Campaigns.Live,
        )
      : 0;
    if (!enabledModules(env).has("campaigns"))
      return { enrolled: lifecycle };
    const enrolled = yield* inTenant(
      env,
      tenantId,
      Campaigns.use((s) => s.enrollForTrigger(event.type, recipients)),
      Campaigns.Live,
    );
    return { enrolled: lifecycle + enrolled };
  });
}

export function publishDomainEvent(
  env: EdgeEnv,
  tenantId: string,
  eventId: string,
) {
  return Effect.gen(function* () {
    return yield* inTenant(
      env,
      tenantId,
      Effect.flatMap(Outbox, (s) => s.published(eventId)),
      Outbox.Live,
    );
  });
}

export interface DrainTenantEventsResult {
  readonly processed: number;
  readonly failed: number;
  readonly emailsSent: number;
}

/**
 * Drain a tenant's pending supported non-native outbox events directly (notifying recipients,
 * enrolling campaigns, marking events published) and flush queued emails for that tenant.
 */
export function drainTenantEvents(
  env: EdgeEnv,
  tenantId: string,
  limit = 100,
): Effect.Effect<DrainTenantEventsResult, DomainError> {
  return Effect.gen(function* () {
    const { rows, database } = yield* withTenantLayer(
      env,
      tenantId,
      Outbox.Live,
      (_placement, database) =>
        Effect.gen(function* () {
          const outbox = yield* Outbox;
          const rows = yield* outbox.pending(
            Number.MAX_SAFE_INTEGER,
            limit,
            [...supportedEvents],
          );
          return { rows, database };
        }),
    );

    let processed = 0;
    let failed = 0;

    // Exclude native.* events (matching apps/worker) so drainJobs never hijacks Temporal deliveries.
    for (const row of rows) {
      if (row.type.startsWith("native.") || !supportedEvents.has(row.type)) {
        continue;
      }
      const outcome = yield* Effect.gen(function* () {
        const event = yield* loadDomainEvent(env, tenantId, row.id);
        const trace: TraceCarrier | undefined = event.traceContext ?? undefined;
        yield* observe(
          Effect.gen(function* () {
            const recipients = yield* eventRecipients(env, tenantId, event);
            for (const recipient of recipients) {
              yield* notifyEventRecipient(env, tenantId, event, recipient);
            }
            yield* enrollEventCampaigns(env, tenantId, event, recipients);
            yield* captureDomainEvent(env, tenantId, event, recipients);
            yield* publishDomainEvent(env, tenantId, row.id);
          }),
          "application.event",
          env,
          trace,
        );
        return true;
      }).pipe(
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("Outbox domain event drain failed", {
            tenantId,
            eventId: row.id,
            code: error.code,
          }).pipe(Effect.as(false)),
        ),
      );
      if (outcome) {
        processed += 1;
      } else {
        failed += 1;
      }
    }

    const emailOutcome = yield* sendPendingEmails(database, env, tenantId).pipe(
      Effect.catchTag("DomainError", (error) =>
        Effect.logWarning("Post-drain email flush failed", {
          tenantId,
          code: error.code,
        }).pipe(Effect.as({ sent: 0 })),
      ),
    );

    return {
      processed,
      failed,
      emailsSent: emailOutcome.sent,
    };
  });
}
