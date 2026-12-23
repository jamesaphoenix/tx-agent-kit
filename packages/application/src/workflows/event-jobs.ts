import { Audit } from "@domains/audit";
import {
  Campaigns,
  Email,
  hasImmediateLifecycleEmail,
} from "@domains/email";
import { FeatureBoard } from "@domains/feature-board";
import { Organizations } from "@domains/organization";
import type { OutboxEvent } from "@domains/outbox";
import { failure, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { inControl, inTenant } from "../platform/context";
import { enabledModules } from "../platform/operation-access";
import {
  captureDomainEvent,
  isOwner,
  lifecycleEnabled,
} from "./lifecycle-jobs";

/** Events that people, campaigns or product analytics hear about. */
export const supportedEvents: readonly string[] = [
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
];

/** Billing news is for the people who can act on it, and none of them may miss it. */
const isBillingNews = (type: string) => type.startsWith("billing.");

export function eventRecipients(
  env: EdgeEnv,
  tenantId: string,
  event: Pick<OutboxEvent, "type" | "payload">,
) {
  return Effect.gen(function* () {
    const memberRows = yield* inControl(
      env,
      Organizations.use((s) =>
        isBillingNews(event.type)
          ? s.listAdministratorsWithUsers(tenantId)
          : s.listMembersWithUsers(tenantId),
      ),
      Organizations.Live,
    );
    const members = memberRows.map((m) => ({
      id: m.userId,
      email: m.email,
      role: m.role,
    }));
    if (event.type !== "feature.status_changed") return members;
    const { featureId } = event.payload;
    if (typeof featureId !== "string")
      return yield* failure("invalid", "Invalid feature status event");
    const voters = yield* inTenant(
      env,
      tenantId,
      FeatureBoard.use((s) => s.voters(featureId)),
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
      const news = `Your organization has an update: ${title}.`;
      const billing = isBillingNews(event.type);
      const audit = yield* Audit;
      const email = yield* Email;
      yield* audit.notify(event.id, recipient.id, title);
      if (hasLifecycleEmail) return;
      yield* email.enqueue({
        id: `${event.id}:${recipient.id}`,
        recipient: recipient.email,
        subject: title,
        body: billing
          ? `${news}\n\n${new URL(`/billing?org=${encodeURIComponent(tenantId)}`, env.APP_URL).toString()}`
          : news,
        transactional: billing,
      });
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

/** Tells everyone who should hear about an event. Safe to run twice for one event. */
export const announceEvent = (env: EdgeEnv, event: OutboxEvent) =>
  Effect.gen(function* () {
    const { tenantId } = event;
    const recipients = yield* eventRecipients(env, tenantId, event);
    for (const recipient of recipients)
      yield* notifyEventRecipient(env, tenantId, event, recipient);
    yield* enrollEventCampaigns(env, tenantId, event, recipients);
    yield* captureDomainEvent(env, tenantId, event, recipients);
  });
