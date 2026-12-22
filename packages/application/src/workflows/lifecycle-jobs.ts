import { project } from "@tx-agent-kit/config";
import type { LifecycleCampaign } from "@tx-agent-kit/email";
import { buildEmailFeedbackLinks } from "@tx-agent-kit/feedback";
import { Organizations } from "@tx-agent-kit/organization";
import { captureServerEvent, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl } from "../platform/context";

export interface EventRecipient {
  readonly id: string;
  readonly email: string;
  readonly role: string;
}

/** On by default. `LIFECYCLE_EMAILS=off` stops enrollment and ends live drips when next due. */
export const lifecycleEnabled = (env: Pick<EdgeEnv, "LIFECYCLE_EMAILS">) =>
  env.LIFECYCLE_EMAILS !== "off";

export const isOwner = (member: { readonly role?: string }) =>
  member.role?.split(",").includes("owner") ?? false;

/**
 * Forward one domain event to PostHog under the organization group. Never fails:
 * analytics must not block the outbox. `$insert_id` deduplicates redeliveries.
 */
export const captureDomainEvent = (
  env: EdgeEnv,
  tenantId: string,
  event: { readonly id: string; readonly type: string },
  recipients: readonly EventRecipient[],
) =>
  Effect.promise(() =>
    captureServerEvent(env, {
      event: event.type,
      distinctId: recipients.find(isOwner)?.id ?? tenantId,
      properties: { $insert_id: event.id },
      groups: { organization: tenantId },
    }),
  );

/**
 * Render a due step from current data. Returns null when the enrollment must end:
 * lifecycle email is off, or the recipient no longer owns the organization.
 */
export const renderLifecycleStep = (
  env: EdgeEnv,
  tenantId: string,
  recipient: string,
  campaign: LifecycleCampaign,
  stepIndex: number,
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
