const DAY_MS = 24 * 60 * 60 * 1000;

/** Facts resolved fresh when a step is due, never stored on the enrollment. */
export interface LifecycleContext {
  readonly productName: string;
  readonly supportEmail: string;
  readonly appUrl: string;
  readonly recipientName: string;
  /** Signed one-click reason links; empty unless the campaign sets `feedbackSource`. */
  readonly feedbackLinks: readonly {
    readonly label: string;
    readonly url: string;
  }[];
}

export interface LifecycleStep {
  /** Delay from enrollment (first step) or from the previous step being sent. */
  readonly delayMs: number;
  readonly subject: (context: LifecycleContext) => string;
  readonly body: (context: LifecycleContext) => string;
}

export interface LifecycleCampaign {
  /** Stable identity. A recipient is enrolled at most once per slug and organization, ever. */
  readonly slug: string;
  /** Domain event that enrolls the organization's owners. */
  readonly trigger: string;
  /** Domain events that end every live enrollment in the organization. */
  readonly cancelOn: readonly string[];
  readonly feedbackSource?: "cancellation" | "check_in";
  readonly steps: readonly LifecycleStep[];
}

/**
 * Events that prove an organization got value. Replace `feature.created` with
 * your product's own first-value event, or emit `lifecycle.activated`.
 */
export const activationEvents = [
  "feature.created",
  "lifecycle.activated",
  "billing.subscription_started",
] as const;

/**
 * Lifecycle emails, defined only here. There is no database copy to sync: copy
 * edits reach live enrollments, and removing a campaign ends its enrollments.
 * Append steps rather than inserting them, because progress is stored by index.
 */
export const lifecycleCampaigns: readonly LifecycleCampaign[] = [
  {
    slug: "welcome-v1",
    trigger: "organization.created",
    cancelOn: [],
    steps: [
      {
        delayMs: 0,
        subject: (c) => `Welcome to ${c.productName}`,
        body: (c) =>
          `Hi ${c.recipientName},\n\nYour workspace is ready. The best next step is to open it and create your first item:\n${c.appUrl}/dashboard\n\nQuestions? Write to ${c.supportEmail}.`,
      },
    ],
  },
  {
    slug: "activation-v1",
    trigger: "organization.created",
    cancelOn: activationEvents,
    steps: [
      {
        delayMs: 2 * DAY_MS,
        subject: (c) => `Your next step in ${c.productName}`,
        body: (c) =>
          `Hi ${c.recipientName},\n\nYour workspace is set up but nothing has been created in it yet. It only takes a few minutes to start:\n${c.appUrl}/dashboard`,
      },
      {
        delayMs: 3 * DAY_MS,
        subject: () => "Can I help you get started?",
        body: (c) =>
          `Hi ${c.recipientName},\n\nIf something is unclear or missing, tell us at ${c.supportEmail} and a person will answer. When you are ready, pick up here:\n${c.appUrl}/dashboard`,
      },
    ],
  },
  {
    slug: "subscription-thank-you-v1",
    trigger: "billing.subscription_started",
    cancelOn: [],
    steps: [
      {
        delayMs: 0,
        subject: (c) => `Thank you for subscribing to ${c.productName}`,
        body: (c) =>
          `Hi ${c.recipientName},\n\nThank you for subscribing. You can manage your plan and invoices at any time:\n${c.appUrl}/billing\n\nIf anything is not working the way you expect, write to ${c.supportEmail}.`,
      },
    ],
  },
  {
    slug: "win-back-v1",
    trigger: "billing.subscription_cancelled",
    cancelOn: ["billing.subscription_started"],
    feedbackSource: "cancellation",
    steps: [
      {
        delayMs: DAY_MS,
        subject: () => "What could we have done better?",
        body: (c) =>
          `Hi ${c.recipientName},\n\nYour subscription has ended. Would you tell us why? One click is enough:\n\n${c.feedbackLinks.map((link) => `${link.label}: ${link.url}`).join("\n")}`,
      },
      {
        delayMs: 30 * DAY_MS,
        subject: (c) => `Your ${c.productName} workspace`,
        body: (c) =>
          `Hi ${c.recipientName},\n\nIf your plans have changed, you can restart your subscription here:\n${c.appUrl}/billing`,
      },
    ],
  },
];

const LIFECYCLE_PREFIX = "lifecycle:";

/** Value stored in `email_enrollments.campaign_id` for a code-defined campaign. */
export const lifecycleCampaignId = (slug: string) => `${LIFECYCLE_PREFIX}${slug}`;

export const isLifecycleCampaignId = (id: string) =>
  id.startsWith(LIFECYCLE_PREFIX);

export const findLifecycleCampaign = (campaignId: string) =>
  lifecycleCampaigns.find(
    (campaign) => lifecycleCampaignId(campaign.slug) === campaignId,
  );

/** True when the trigger already sends an owner a purpose-written email straight away. */
export const hasImmediateLifecycleEmail = (eventType: string) =>
  lifecycleCampaigns.some(
    (campaign) =>
      campaign.trigger === eventType && campaign.steps[0]?.delayMs === 0,
  );
