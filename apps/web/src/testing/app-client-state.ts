import type {
  EmailFeedbackSessionResponseSchema,
  FeedbackRatingSchema,
  FeedbackReportSchema,
  PrivateFeedbackItemsResponseSchema,
  PrivateFeedbackRankingsResponseSchema,
  PrivateFeedbackSummaryResponseSchema,
} from "@tx-agent-kit/application/api";

export interface AppTestRequest {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly body: string | null;
  readonly headers: Headers;
}

export type AppTestResponder = (
  request: AppTestRequest,
) => Response | Promise<Response>;

export type FeatureStatusValue = "open" | "planned" | "in_progress" | "done";

export interface MockHandlerContext {
  readonly state: AppTestState;
  readonly patch: (update: Partial<AppTestState>) => void;
  readonly nextId: (prefix: string) => string;
  readonly now: number;
  readonly iso: string;
}

export type MockRouteHandler = (
  ctx: MockHandlerContext,
  req: AppTestRequest,
) => Response | undefined;

export interface MockRoute {
  readonly method?: string;
  readonly path: string | RegExp;
  readonly handle: (
    ctx: MockHandlerContext,
    req: AppTestRequest,
    params: ReadonlyArray<string>,
  ) => Response;
}

export function matchMockRoutes(
  routes: ReadonlyArray<MockRoute>,
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  for (const route of routes) {
    if (route.method !== undefined && route.method !== req.method) continue;
    if (typeof route.path === "string") {
      if (route.path === req.pathname) return route.handle(ctx, req, []);
      continue;
    }
    const matched = route.path.exec(req.pathname);
    if (matched) return route.handle(ctx, req, matched.slice(1));
  }
  return undefined;
}

export interface AppTestState {
  identity: {
    userId: string;
    keyTenantId?: string;
    permissions?: string[];
  };
  modules: string[];
  organizations: Array<{ id: string; name: string; role: string }>;
  adminOrganizations: Array<{
    id: string;
    name: string;
    slug: string;
    logo: string | null;
    createdAt: string;
    metadata: string | null;
  }>;
  permissions: { admin: boolean; owner: boolean };
  workspaces: Array<{
    id: string;
    name: string;
    memberCount: number;
    organizationId: string;
    createdAt: string;
    updatedAt: string | null;
  }>;
  members: Array<{
    id: string;
    organizationId: string;
    userId: string;
    role: string;
    createdAt: string;
    name: string;
    email: string;
  }>;
  invitations: Array<{
    id: string;
    organizationId: string;
    email: string;
    role: string | null;
    teamId: string | null;
    status: string;
    expiresAt: string;
    createdAt: string;
    inviterId: string;
  }>;
  apiKeys: Array<{
    id: string;
    name: string | null;
    prefix: string | null;
    expiresAt: string | null;
    enabled: boolean | null;
    createdAt: string;
  }>;
  features: Array<{
    id: string;
    tenantId: string;
    title: string;
    description: string;
    status: FeatureStatusValue;
    userId: string;
    createdAt: number;
  }>;
  feedback: Array<{
    id: string;
    title: string;
    description: string;
    status: "open" | "planned" | "in_progress" | "done" | "declined";
    userId: string;
    createdAt: number;
    voteCount: number;
  }>;
  feedbackAccess: { canModerate: boolean };
  feedbackComments: Record<
    string,
    Array<{
      id: string;
      requestId: string;
      userId: string;
      body: string;
      createdAt: number;
    }>
  >;
  feedbackReports: Array<typeof FeedbackReportSchema.Type>;
  feedbackRatings: Array<typeof FeedbackRatingSchema.Type>;
  adminFeedbackSummary: typeof PrivateFeedbackSummaryResponseSchema.Type;
  adminFeedbackItems: Array<
    (typeof PrivateFeedbackItemsResponseSchema.Type)["items"][number]
  >;
  adminFeedbackRankings: typeof PrivateFeedbackRankingsResponseSchema.Type;
  emailFeedbackSession: typeof EmailFeedbackSessionResponseSchema.Type;
  emailFeedbackSubmissions: Array<{
    token: string;
    reason: string;
    details: string | null;
  }>;
  notifications: Array<{
    id: string;
    tenantId: string;
    userId: string;
    title: string;
    readAt: number | null;
    createdAt: number;
  }>;
  emailDelivery: {
    mode: "preview" | "unconfigured" | "enabled";
    message: string;
  };
  emailPreviews: Array<{
    id: string;
    tenantId: string;
    recipient: string;
    subject: string;
    body: string;
    status: "pending" | "sent" | "suppressed";
    providerId: string | null;
    createdAt: number;
    sentAt: number | null;
  }>;
  emailPreferences: Array<{
    id: string;
    tenantId: string;
    recipient: string;
    unsubscribedAt: number | null;
  }>;
  campaigns: Array<{
    id: string;
    tenantId: string;
    name: string;
    trigger: string;
    steps: Array<{ delayMs: number; subject: string; body: string }>;
    createdAt: number;
    cancelledAt: number | null;
  }>;
  automations: Array<{
    id: string;
    tenantId: string;
    name: string;
    action: string;
    intervalMs: number;
    enabled: boolean;
    nextRunAt: number;
    createdAt: number;
  }>;
  automationRuns: Record<
    string,
    Array<{
      id: string;
      tenantId: string;
      automationId: string;
      status: string;
      createdAt: number;
    }>
  >;
  nativeJobs: Array<{
    id: string;
    tenantId: string;
    target: "rendering" | "agent-runtime";
    kind: string;
    input: Record<string, string | number | boolean | null>;
    status:
      | "requested"
      | "ready"
      | "awaiting_approval"
      | "succeeded"
      | "failed"
      | "cancelled";
    credits: number;
    billingMode: "fixed" | "metered";
    pricingPolicyId: string | null;
    checkpoint: Record<string, string | number | boolean | null> | null;
    deadlineAt: number;
    result: Record<string, string | number | boolean | null> | null;
    createdAt: number;
    completedAt: number | null;
  }>;
  nativeBudgets: Record<
    string,
    {
      budget: {
        tenantId: string;
        jobId: string;
        limitCredits: number;
        spentCredits: number;
        allocatedCredits: number;
        revision: number;
        status: "active" | "awaiting_approval" | "reconciliation" | "closed";
        policy: {
          id: string;
          creditsPerUsd: string;
          markupBasisPoints: number;
        };
        deadlineAt: number;
        createdAt: number;
      };
      actions: Array<{
        tenantId: string;
        jobId: string;
        actionId: string;
        operation: string;
        maxCredits: number;
        state: "reserved" | "started" | "recorded" | "uncertain" | "released";
        actualCredits: number | null;
        reconciledBy: string | null;
        providerReference: string | null;
        providerCostUsd: string | null;
        result: Record<string, string | number | boolean | null> | null;
        createdAt: number;
        completedAt: number | null;
      }>;
      requests: Array<{
        tenantId: string;
        id: string;
        jobId: string;
        expectedRevision: number;
        requestedBudgetCredits: number;
        status: "pending" | "approved" | "rejected";
        approvedBudgetCredits: number | null;
        decidedBy: string | null;
        createdAt: number;
        decidedAt: number | null;
      }>;
    }
  >;
  nativeDeliveries: Array<{
    id: string;
    tenantId: string;
    eventId: string;
    consumer: string;
    status: "pending" | "accepted" | "dead";
    attempts: number;
    leaseUntil: number | null;
    nextAttemptAt: number;
    acceptedAt: number | null;
  }>;
  jobs: Array<{
    id: string;
    tenantId: string;
    type: string;
    payload: Record<string, string | number | boolean | null>;
    traceContext: { traceparent: string; tracestate?: string } | null;
    createdAt: number;
    publishedAt: number | null;
  }>;
  capabilities: Array<{
    id: string;
    command: string;
    method: string;
    path: string;
    access: string;
    status: "allowed" | "requires_context";
    effects: {
      readOnly: boolean;
      billable: boolean;
      destructive: boolean;
      idempotent: boolean;
    };
    surfaces: Array<"api" | "sdk" | "cli" | "mcp">;
  }>;
}

function defaultAdminFeedbackSummary(
  iso: string,
): AppTestState["adminFeedbackSummary"] {
  return {
    app: "tx-agent-kit",
    since: "30d",
    generatedAt: iso,
    totals: {
      totalItems: 0,
      untriagedCount: 0,
      byStatus: { new: 0, reviewed: 0, resolved: 0, ignored: 0 },
      bySentiment: { positive: 0, neutral: 0, negative: 0 },
      bySource: [
        { source: "feature_request", count: 0, untriagedCount: 0 },
        { source: "support_report", count: 0, untriagedCount: 0 },
        { source: "email_exit", count: 0, untriagedCount: 0 },
        { source: "stripe_cancel", count: 0, untriagedCount: 0 },
      ],
    },
    responseRates: [
      {
        channel: "stripe_cancellation",
        label: "Stripe cancellation survey",
        asked: 0,
        answered: 0,
        ratePercent: 0,
      },
    ],
    topReasons: [],
    highlights: { latestNegative: [] },
  };
}

function defaultEmailFeedbackSession(): AppTestState["emailFeedbackSession"] {
  return {
    valid: true,
    source: "trial_exit",
    existingReason: null,
    existingDetails: null,
    reasons: [
      { reason: "too_expensive", label: "Too expensive for our budget" },
      { reason: "missing_features", label: "Missing a feature we need" },
      { reason: "too_complex", label: "Hard to set up or use" },
      { reason: "other", label: "Something else" },
    ],
  };
}

export function createDefaultAppTestState(
  overrides: Partial<AppTestState> = {},
): AppTestState {
  const iso = "2026-10-01T10:00:00.000Z";
  return {
    identity: { userId: "user-1" },
    modules: ["campaigns", "automations", "admin"],
    organizations: [{ id: "org-1", name: "Acme Corp", role: "owner" }],
    adminOrganizations: [
      {
        id: "org-1",
        name: "Acme Corp",
        slug: "acme-corp",
        logo: null,
        createdAt: iso,
        metadata: null,
      },
    ],
    permissions: { admin: true, owner: true },
    workspaces: [
      {
        id: "ws-1",
        name: "Core Product",
        memberCount: 1,
        organizationId: "org-1",
        createdAt: iso,
        updatedAt: null,
      },
    ],
    members: [
      {
        id: "mem-1",
        organizationId: "org-1",
        userId: "user-1",
        role: "owner",
        createdAt: iso,
        name: "Alex Owner",
        email: "owner@example.test",
      },
    ],
    invitations: [],
    apiKeys: [],
    features: [],
    feedback: [],
    feedbackAccess: { canModerate: true },
    feedbackComments: {},
    feedbackReports: [],
    feedbackRatings: [],
    adminFeedbackSummary: defaultAdminFeedbackSummary(iso),
    adminFeedbackItems: [],
    adminFeedbackRankings: {
      app: "tx-agent-kit",
      kind: "ratings",
      since: "30d",
      totalVotes: 0,
      items: [],
    },
    emailFeedbackSession: defaultEmailFeedbackSession(),
    emailFeedbackSubmissions: [],
    notifications: [],
    emailDelivery: {
      mode: "preview",
      message: "Email is previewed locally.",
    },
    emailPreviews: [],
    emailPreferences: [
      {
        id: "ep-1",
        tenantId: "org-1",
        recipient: "owner@example.test",
        unsubscribedAt: null,
      },
    ],
    campaigns: [],
    automations: [],
    automationRuns: {},
    nativeJobs: [],
    nativeBudgets: {},
    nativeDeliveries: [],
    jobs: [],
    capabilities: [],
    ...overrides,
  };
}
