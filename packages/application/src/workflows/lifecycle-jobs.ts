import { project } from "@tx-agent-kit/config";
import type { LifecycleCampaign } from "@domains/email";
import { buildEmailFeedbackLinks } from "@domains/feedback";
import { Organizations } from "@domains/organization";
import { captureServerEvent, type AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl } from "../platform/context";

export interface EventRecipient {
  readonly id: string;
  readonly email: string;
  readonly role: string;
}

/** On by default. `LIFECYCLE_EMAILS=off` stops enrollment and ends live drips when next due. */
export const lifecycleEnabled = (env: Pick<AppEnv, "LIFECYCLE_EMAILS">) =>
  env.LIFECYCLE_EMAILS !== "off";

export const isOwner = (member: { readonly role?: string }) =>
  member.role?.split(",").includes("owner") ?? false;

/** Forward one domain event to PostHog under the organization group. `$insert_id` deduplicates redeliveries. */
export const captureDomainEvent = (
  env: AppEnv,
  tenantId: string,
  event: { readonly id: string; readonly type: string },
  recipients: readonly EventRecipient[],
) =>
  captureServerEvent(env, {
    event: event.type,
    distinctId: recipients.find(isOwner)?.id ?? tenantId,
    properties: { $insert_id: event.id },
    groups: { organization: tenantId },
  });

export interface LifecycleStepTarget {
  readonly tenantId: string;
  readonly recipient: string;
  readonly campaign: LifecycleCampaign;
  readonly stepIndex: number;
}

/**
 * Render a due step from current data. Returns null when the enrollment must end:
 * lifecycle email is off, or the recipient no longer owns the organization.
 */
export const renderLifecycleStep = (
  env: AppEnv,
  { tenantId, recipient, campaign, stepIndex }: LifecycleStepTarget,
) =>
  Effect.gen(function* () {
    const step = campaign.steps[stepIndex];
    if (!step || !lifecycleEnabled(env)) return null;
    const members = yield* inControl(
      env,
      Organizations.use((s) => s.listMembersWithUsers(tenantId)),
      Organizations.Live,
    );
    const owner = members.find(
      (member) => isOwner(member) && member.email.toLowerCase() === recipient,
    );
    if (!owner) return null;
    const feedbackLinks = campaign.feedbackSource
      ? yield* Effect.succeed(
          buildEmailFeedbackLinks({
            userId: owner.userId,
            email: owner.email,
            source: campaign.feedbackSource,
            secret: env.AUTH_SECRET,
            appUrl: env.APP_URL,
          }),
        )
      : [];
    const context = {
      productName: project.name,
      supportEmail: project.supportEmail,
      appUrl: env.APP_URL.replace(/\/+$/, ""),
      recipientName: owner.name.trim() || "there",
      feedbackLinks,
    };
    return { subject: step.subject(context), body: step.body(context) };
  });
