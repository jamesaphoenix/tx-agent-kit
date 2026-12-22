import { Schema, type Layer } from "effect";
import {
  FeedbackTriageUpdateRequestSchema,
  SubmitEmailFeedbackInput,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
  type EmailFeedbackSessionResponseSchema,
  type FeedbackRatingSchema,
  type FeedbackReportSchema,
  type PrivateFeedbackItemsResponseSchema,
  type PrivateFeedbackRankingsResponseSchema,
  type PrivateFeedbackSummaryResponseSchema,
} from "@tx-agent-kit/application/api";
import { makeEdgeClientLive, type EdgeClient } from "@/lib/edge-client";

export interface EdgeTestRequest {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly body: string | null;
  readonly headers: Headers;
}

export type EdgeTestResponder = (
  request: EdgeTestRequest,
) => Response | Promise<Response>;

export function jsonResponse(
  body: object | ReadonlyArray<object | string | number | boolean | null>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function errorResponse(
  tag:
    | "ValidationError"
    | "AuthenticationError"
    | "AuthorizationError"
    | "NotFoundError"
    | "ConflictError"
    | "UnavailableError",
  message: string,
  status = 400,
): Response {
  return jsonResponse({ _tag: tag, message }, status);
}

export type FeatureStatusValue = "open" | "planned" | "in_progress" | "done";

export interface EdgeTestState {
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
  creditAccount: {
    tenantId: string;
    balance: number;
    frozen: boolean;
    spendCap: number | null;
    createdAt: number;
  };
  creditLedger: Array<{
    id: string;
    tenantId: string;
    reference: string;
    amount: number;
    kind: "grant" | "reserve" | "settle" | "release" | "refund";
    createdAt: number;
  }>;
  usage: Array<{
    id: string;
    tenantId: string;
    reservationId: string;
    operation: string;
    amount: number;
    createdAt: number;
  }>;
  subscription: Array<{
    tenantId: string;
    status: string;
    priceId: string | null;
    updatedAt: number;
  }>;
  billingCapabilities: {
    checkoutAvailable: boolean;
    portalAvailable: boolean;
    topupAvailable: boolean;
    message: string | null;
  };
  recharge: {
    tenantId: string;
    enabled: boolean;
    threshold: number;
    monthlyLimitCents: number;
    lastAttemptAt: number;
    pendingPaymentIntentId: string | null;
    status: "idle" | "pending" | "requires_action" | "failed";
    clientSecret: string | null;
  };
  invoices: Array<{
    id: string;
    status: string | null;
    amount: number;
    currency: string;
    url: string | null;
    createdAt: number;
  }>;
  stripePublicKey: { key: string | null };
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
    createdAt: number;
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

export function createDefaultEdgeTestState(
  overrides: Partial<EdgeTestState> = {},
): EdgeTestState {
  const now = 1760000000000;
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
    adminFeedbackSummary: {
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
    },
    adminFeedbackItems: [],
    adminFeedbackRankings: {
      app: "tx-agent-kit",
      kind: "ratings",
      since: "30d",
      totalVotes: 0,
      items: [],
    },
    emailFeedbackSession: {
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
    },
    emailFeedbackSubmissions: [],
    creditAccount: {
      tenantId: "org-1",
      balance: 2500,
      frozen: false,
      spendCap: 5000,
      createdAt: now,
    },
    creditLedger: [],
    usage: [],
    subscription: [
      {
        tenantId: "org-1",
        status: "active",
        priceId: "price_pro",
        updatedAt: now,
      },
    ],
    billingCapabilities: {
      checkoutAvailable: true,
      portalAvailable: true,
      topupAvailable: true,
      message: null,
    },
    recharge: {
      tenantId: "org-1",
      enabled: false,
      threshold: 250,
      monthlyLimitCents: 10000,
      lastAttemptAt: 0,
      pendingPaymentIntentId: null,
      status: "idle",
      clientSecret: null,
    },
    invoices: [],
    stripePublicKey: { key: "pk_test_effect_ui" },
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

function parseBody<S extends Schema.Codec<object>>(
  schema: S,
  raw: string | null,
): S["Type"] {
  return Schema.decodeSync(Schema.fromJsonString(schema))(raw ?? "{}");
}

/**
 * In-memory EdgeClient Layer backed by real `makeEdgeClient` + `EdgeApi` schema decoding.
 * Supports stateful CRUD mutations for realistic HtmlPlay integration tests with zero network I/O.
 */
export function EdgeClientTest(
  overrides: Partial<EdgeTestState> = {},
  customResponder?: EdgeTestResponder,
): {
  readonly layer: Layer.Layer<EdgeClient>;
  readonly state: EdgeTestState;
  readonly requests: Array<EdgeTestRequest>;
} {
  const state = createDefaultEdgeTestState(overrides);
  const requests: Array<EdgeTestRequest> = [];
  let seq = 100;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, "http://edge.test");
    const method = (
      init?.method ??
      (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    let body: string | null = null;
    if (typeof init?.body === "string") {
      body = init.body;
    } else if (init?.body instanceof Uint8Array) {
      body = new TextDecoder().decode(init.body);
    } else if (init?.body instanceof ArrayBuffer) {
      body = new TextDecoder().decode(new Uint8Array(init.body));
    } else if (
      input instanceof Request &&
      method !== "GET" &&
      method !== "HEAD"
    ) {
      body = await input.clone().text();
    }

    const req: EdgeTestRequest = {
      method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      body,
      headers,
    };
    requests.push(req);

    if (customResponder) {
      const maybe = await customResponder(req);
      if (maybe.status !== 418) {
        return maybe;
      }
    }

    const p = url.pathname;
    const now = Date.now();
    const iso = new Date(now).toISOString();

    if (method === "GET" && p === "/api/health") return jsonResponse({ ok: true });
    if (method === "GET" && p === "/api/identity") return jsonResponse(state.identity);
    if (method === "GET" && p === "/api/capabilities") return jsonResponse(state.capabilities);
    if (method === "GET" && p === "/api/modules") return jsonResponse(state.modules);
    if (method === "GET" && p === "/api/admin/organizations") return jsonResponse(state.adminOrganizations);
    if (method === "GET" && p === "/api/admin/feedback/summary") {
      const redact = url.searchParams.get("redactPii") === "true";
      const summary = state.adminFeedbackSummary;
      return jsonResponse({
        ...summary,
        highlights: {
          latestNegative: summary.highlights.latestNegative.map((item) =>
            redact
              ? {
                  ...item,
                  actorEmail: item.actorEmail
                    ? `${item.actorEmail.charAt(0)}***@${item.actorEmail.split("@")[1] ?? ""}`
                    : null,
                  actorName: null,
                }
              : item,
          ),
        },
      });
    }
    if (method === "GET" && p === "/api/admin/feedback/items") {
      const source = url.searchParams.get("source");
      const status = url.searchParams.get("status");
      const sentiment = url.searchParams.get("sentiment");
      const q = url.searchParams.get("q")?.trim().toLowerCase() ?? "";
      const redact = url.searchParams.get("redactPii") === "true";
      const filtered = state.adminFeedbackItems
        .filter((item) => {
          if (source && item.source !== source) return false;
          if (status && item.status !== status) return false;
          if (sentiment && item.sentiment !== sentiment) return false;
          if (q.length > 0) {
            const hay = `${item.summary} ${item.details ?? ""} ${item.category ?? ""} ${item.actorEmail ?? ""}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .map((item) =>
          redact
            ? {
                ...item,
                actorEmail: item.actorEmail
                  ? `${item.actorEmail.charAt(0)}***@${item.actorEmail.split("@")[1] ?? ""}`
                  : null,
                actorName: null,
              }
            : item,
        );
      return jsonResponse({
        app: state.adminFeedbackSummary.app,
        items: filtered,
        nextCursor: null,
        totalMatching: filtered.length,
      });
    }
    if (method === "GET" && p === "/api/admin/feedback/rankings") {
      return jsonResponse(state.adminFeedbackRankings);
    }
    const adminTriageMatch =
      /^\/api\/admin\/feedback\/items\/([^/]+)\/([^/]+)$/.exec(p);
    if (adminTriageMatch && method === "PATCH") {
      const source = decodeURIComponent(adminTriageMatch[1]);
      const id = decodeURIComponent(adminTriageMatch[2]);
      const patch = parseBody(FeedbackTriageUpdateRequestSchema, body);
      const found = state.adminFeedbackItems.find(
        (item) => item.source === source && item.id === id,
      );
      const nextStatus = patch.status ?? found?.status ?? "new";
      const nextNote =
        patch.triageNote !== undefined
          ? patch.triageNote
          : (found?.triageNote ?? null);
      const nextLinear =
        patch.linearIssueUrl !== undefined
          ? patch.linearIssueUrl
          : (found?.linearIssueUrl ?? null);
      if (found) {
        state.adminFeedbackItems = state.adminFeedbackItems.map((item) =>
          item.source === source && item.id === id
            ? {
                ...item,
                status: nextStatus,
                triageNote: nextNote,
                linearIssueUrl: nextLinear,
                updatedAt: iso,
              }
            : item,
        );
      }
      return jsonResponse({
        updated: true,
        source,
        id,
        status: nextStatus,
        triageNote: nextNote,
        linearIssueUrl: nextLinear,
        updatedAt: iso,
      });
    }

    // Organizations
    if (method === "GET" && p === "/api/organizations") return jsonResponse(state.organizations);
    if (method === "POST" && p === "/api/organizations") {
      const data = parseBody(Schema.Struct({ name: Schema.String, slug: Schema.String }), body);
      const id = nextId("org");
      state.organizations.push({ id, name: data.name, role: "owner" });
      state.workspaces.push({
        id: nextId("ws"),
        name: data.name,
        memberCount: 1,
        organizationId: id,
        createdAt: iso,
        updatedAt: null,
      });
      return jsonResponse({ id, name: data.name });
    }
    const orgMatch = /^\/api\/organizations\/([^/]+)$/.exec(p);
    if (orgMatch) {
      const orgId = orgMatch[1];
      if (method === "PATCH") {
        const data = parseBody(Schema.Struct({ name: Schema.String }), body);
        const found = state.organizations.find((o) => o.id === orgId);
        if (found) found.name = data.name;
        return jsonResponse({ id: orgId, name: data.name });
      }
      if (method === "DELETE") {
        state.organizations = state.organizations.filter((o) => o.id !== orgId);
        return jsonResponse({ ok: true });
      }
    }
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/bootstrap$/.test(p)) {
      return jsonResponse(state.creditAccount);
    }
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/transfer$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    // Permissions
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/permissions$/.test(p)) {
      return jsonResponse(state.permissions);
    }

    // Workspaces
    const wsRoot = /^\/api\/organizations\/([^/]+)\/workspaces$/.exec(p);
    if (wsRoot) {
      if (method === "GET") return jsonResponse(state.workspaces);
      if (method === "POST") {
        const data = parseBody(Schema.Struct({ name: Schema.String }), body);
        const created = {
          id: nextId("ws"),
          name: data.name,
          memberCount: 1,
          organizationId: wsRoot[1],
          createdAt: iso,
          updatedAt: null,
        };
        state.workspaces.push(created);
        return jsonResponse(created);
      }
    }
    const wsItem = /^\/api\/organizations\/[^/]+\/workspaces\/([^/]+)$/.exec(p);
    if (wsItem) {
      const wsId = wsItem[1];
      if (method === "GET") {
        const found = state.workspaces.find((w) => w.id === wsId);
        return found
          ? jsonResponse(found)
          : errorResponse("NotFoundError", "Workspace not found", 404);
      }
      if (method === "PATCH") {
        const data = parseBody(Schema.Struct({ name: Schema.String }), body);
        const found = state.workspaces.find((w) => w.id === wsId);
        if (!found) return errorResponse("NotFoundError", "Workspace not found", 404);
        found.name = data.name;
        return jsonResponse(found);
      }
      if (method === "DELETE") {
        state.workspaces = state.workspaces.filter((w) => w.id !== wsId);
        return jsonResponse({ ok: true });
      }
    }
    if (/^\/api\/organizations\/[^/]+\/workspaces\/[^/]+\/members/.test(p)) {
      if (method === "GET") return jsonResponse(state.members);
      return jsonResponse({ ok: true });
    }

    // Members & Invitations
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/members$/.test(p)) {
      return jsonResponse(state.members);
    }
    const memItem = /^\/api\/organizations\/[^/]+\/members\/([^/]+)$/.exec(p);
    if (memItem) {
      const memberId = memItem[1];
      if (method === "PATCH") {
        const data = parseBody(Schema.Struct({ role: Schema.String }), body);
        const found = state.members.find((m) => m.id === memberId);
        if (found) found.role = data.role;
        return jsonResponse({ ok: true });
      }
      if (method === "DELETE") {
        state.members = state.members.filter((m) => m.id !== memberId);
        return jsonResponse({ ok: true });
      }
    }
    const invRoot = /^\/api\/organizations\/([^/]+)\/invitations$/.exec(p);
    if (invRoot) {
      if (method === "GET") return jsonResponse(state.invitations);
      if (method === "POST") {
        const data = parseBody(
          Schema.Struct({
            email: Schema.String,
            role: Schema.optional(Schema.String),
            workspaceId: Schema.optional(Schema.String),
          }),
          body,
        );
        const created = {
          id: nextId("inv"),
          organizationId: invRoot[1],
          email: data.email,
          role: data.role ?? "member",
          teamId: data.workspaceId ?? null,
          status: "pending",
          expiresAt: iso,
          createdAt: iso,
          inviterId: state.identity.userId,
        };
        state.invitations.push(created);
        return jsonResponse(created);
      }
    }
    const invRevoke = /^\/api\/organizations\/[^/]+\/invitations\/([^/]+)\/revoke$/.exec(p);
    if (invRevoke && method === "POST") {
      state.invitations = state.invitations.filter((i) => i.id !== invRevoke[1]);
      return jsonResponse({ ok: true });
    }
    if (method === "POST" && /^\/api\/invitations\/[^/]+\/accept$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    // API Keys
    if (/^\/api\/organizations\/[^/]+\/api-keys$/.test(p)) {
      if (method === "GET") return jsonResponse(state.apiKeys);
      if (method === "POST") {
        const data = parseBody(Schema.Struct({ name: Schema.String }), body);
        const id = nextId("key");
        const secret = `tk_live_${id}_secret`;
        state.apiKeys.push({
          id,
          name: data.name,
          prefix: "tk_live",
          expiresAt: null,
          enabled: true,
          createdAt: iso,
        });
        return jsonResponse({ id, key: secret });
      }
    }
    const keyItem = /^\/api\/organizations\/[^/]+\/api-keys\/([^/]+)$/.exec(p);
    if (keyItem && method === "DELETE") {
      state.apiKeys = state.apiKeys.filter((k) => k.id !== keyItem[1]);
      return jsonResponse({ ok: true });
    }

    // Features
    const featRoot = /^\/api\/organizations\/([^/]+)\/features$/.exec(p);
    if (featRoot) {
      if (method === "GET") return jsonResponse(state.features);
      if (method === "POST") {
        const data = parseBody(Schema.Struct({ title: Schema.String, description: Schema.String }), body);
        const created = {
          id: nextId("feat"),
          tenantId: featRoot[1],
          title: data.title,
          description: data.description,
          status: "planned" as const,
          userId: state.identity.userId,
          createdAt: now,
        };
        state.features.unshift(created);
        return jsonResponse(created);
      }
    }
    const featVote = /^\/api\/organizations\/[^/]+\/features\/([^/]+)\/vote$/.exec(p);
    if (featVote && method === "POST") return jsonResponse({ ok: true });
    const featItem = /^\/api\/organizations\/[^/]+\/features\/([^/]+)$/.exec(p);
    if (featItem && method === "PATCH") {
      const data = parseBody(Schema.Struct({ status: Schema.Literals(["open", "planned", "in_progress", "done"]) }), body);
      const found = state.features.find((f) => f.id === featItem[1]);
      if (!found) return errorResponse("NotFoundError", "Feature not found", 404);
      found.status = data.status;
      return jsonResponse(found);
    }

    if (method === "GET" && p === "/v1/email/feedback") {
      const token = url.searchParams.get("token");
      if (!token || token === "invalid") {
        return errorResponse("ValidationError", "Invalid or expired feedback link.", 400);
      }
      return jsonResponse(state.emailFeedbackSession);
    }
    if (method === "POST" && p === "/v1/email/feedback") {
      const data = parseBody(SubmitEmailFeedbackInput, body);
      if (!data.token || data.token === "invalid") {
        return errorResponse("ValidationError", "Invalid or expired feedback link.", 400);
      }
      const details = data.details ?? state.emailFeedbackSession.existingDetails ?? null;
      state.emailFeedbackSubmissions.push({
        token: data.token,
        reason: data.reason,
        details,
      });
      state.emailFeedbackSession = {
        ...state.emailFeedbackSession,
        existingReason: data.reason,
        existingDetails: details,
      };
      return jsonResponse({
        recorded: true,
        id: nextId("ef"),
        source: state.emailFeedbackSession.source,
        reason: data.reason,
        details,
        updatedAt: iso,
      });
    }
    if (method === "POST" && p === "/api/feedback/reports") {
      const data = parseBody(SubmitFeedbackReportInput, body);
      const created = {
        id: nextId("rep"),
        category: data.category,
        message: data.message,
        route: data.route ?? null,
        viewport: data.viewport ?? null,
        posthogReplayUrl: data.posthogReplayUrl ?? null,
        actorEmail: "owner@example.test",
        actorName: "Alex Owner",
        userId: state.identity.userId,
        status: "new" as const,
        createdAt: now,
        updatedAt: now,
      };
      state.feedbackReports.unshift(created);
      return jsonResponse(created);
    }
    if (method === "POST" && p === "/api/feedback/ratings") {
      const data = parseBody(UpsertFeedbackRatingInput, body);
      const created = {
        id: nextId("rat"),
        surface: data.surface,
        targetKey: data.targetKey,
        userId: state.identity.userId,
        rating: data.rating,
        reasonTag: data.reasonTag ?? null,
        note: data.note ?? null,
        createdAt: now,
        updatedAt: now,
      };
      state.feedbackRatings.unshift(created);
      return jsonResponse(created);
    }
    // Feedback
    if (method === "GET" && p === "/api/feedback") return jsonResponse(state.feedback);
    if (method === "GET" && p === "/api/feedback/access") return jsonResponse(state.feedbackAccess);
    if (method === "POST" && p === "/api/feedback") {
      const data = parseBody(Schema.Struct({ title: Schema.String, description: Schema.String }), body);
      const created = {
        id: nextId("fb"),
        title: data.title,
        description: data.description,
        status: "open" as const,
        userId: state.identity.userId,
        createdAt: now,
        voteCount: 0,
      };
      state.feedback.unshift(created);
      return jsonResponse(created);
    }
    const fbVote = /^\/api\/feedback\/([^/]+)\/vote$/.exec(p);
    if (fbVote) {
      const found = state.feedback.find((f) => f.id === fbVote[1]);
      if (found) {
        found.voteCount =
          method === "DELETE"
            ? Math.max(0, found.voteCount - 1)
            : found.voteCount + 1;
      }
      return jsonResponse({ ok: true });
    }
    const fbComments = /^\/api\/feedback\/([^/]+)\/comments$/.exec(p);
    if (fbComments) {
      const fbId = fbComments[1];
      if (method === "GET") return jsonResponse(state.feedbackComments[fbId] ?? []);
      if (method === "POST") {
        const data = parseBody(Schema.Struct({ body: Schema.String }), body);
        const created = {
          id: nextId("cmt"),
          requestId: fbId,
          userId: state.identity.userId,
          body: data.body,
          createdAt: now,
        };
        const existing = state.feedbackComments[fbId] ?? [];
        state.feedbackComments[fbId] = [...existing, created];
        return jsonResponse(created);
      }
    }
    const fbItem = /^\/api\/feedback\/([^/]+)$/.exec(p);
    if (fbItem && method === "PATCH") {
      const data = parseBody(Schema.Struct({ status: Schema.Literals(["open", "planned", "in_progress", "done", "declined"]) }), body);
      const found = state.feedback.find((f) => f.id === fbItem[1]);
      if (found) found.status = data.status;
      return jsonResponse({ ok: true });
    }

    // Credits & Billing
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/credits$/.test(p)) {
      return jsonResponse(state.creditAccount);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/credits\/ledger$/.test(p)) {
      return jsonResponse(state.creditLedger);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/usage$/.test(p)) {
      return jsonResponse(state.usage);
    }
    if (method === "PATCH" && /^\/api\/organizations\/[^/]+\/credits\/cap$/.test(p)) {
      const data = parseBody(Schema.Struct({ amount: Schema.NullOr(Schema.Number) }), body);
      state.creditAccount = { ...state.creditAccount, spendCap: data.amount };
      return jsonResponse(state.creditAccount);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/subscription$/.test(p)) {
      return jsonResponse(state.subscription);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/billing\/capabilities$/.test(p)) {
      return jsonResponse(state.billingCapabilities);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/billing\/recharge$/.test(p)) {
      return jsonResponse(state.recharge);
    }
    if (method === "PATCH" && /^\/api\/organizations\/[^/]+\/billing\/recharge$/.test(p)) {
      const data = parseBody(
        Schema.Struct({ enabled: Schema.Boolean, threshold: Schema.Number, monthlyLimitCents: Schema.Number }),
        body,
      );
      state.recharge = { ...state.recharge, ...data };
      return jsonResponse({ ok: true });
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/billing\/public-key$/.test(p)) {
      return jsonResponse(state.stripePublicKey);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/billing\/history$/.test(p)) {
      return jsonResponse(state.invoices);
    }
    if (
      method === "POST" &&
      /^\/api\/organizations\/[^/]+\/billing\/(checkout|portal|topup)$/.test(p)
    ) {
      return jsonResponse({ url: "https://billing.stripe.test/session" });
    }

    // Notifications & Email
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/notifications$/.test(p)) {
      return jsonResponse(state.notifications);
    }
    const notifItem = /^\/api\/organizations\/[^/]+\/notifications\/([^/]+)$/.exec(p);
    if (notifItem && method === "PATCH") {
      const data = parseBody(Schema.Struct({ read: Schema.Boolean }), body);
      const found = state.notifications.find((n) => n.id === notifItem[1]);
      if (found) found.readAt = data.read ? now : null;
      return jsonResponse({ ok: true });
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/email\/delivery$/.test(p)) {
      return jsonResponse(state.emailDelivery);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/email\/previews$/.test(p)) {
      return jsonResponse(state.emailPreviews);
    }
    if (/^\/api\/organizations\/[^/]+\/email\/preferences$/.test(p)) {
      if (method === "GET") return jsonResponse(state.emailPreferences);
      if (method === "PATCH") {
        const data = parseBody(Schema.Struct({ subscribed: Schema.Boolean }), body);
        state.emailPreferences = state.emailPreferences.map((pref) => ({
          ...pref,
          unsubscribedAt: data.subscribed ? null : now,
        }));
        return jsonResponse({ ok: true });
      }
    }
    if (method === "POST" && /^\/api\/unsubscribe\/[^/]+\/[^/]+$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    // Campaigns
    const campRoot = /^\/api\/organizations\/([^/]+)\/campaigns$/.exec(p);
    if (campRoot) {
      if (method === "GET") return jsonResponse(state.campaigns);
      if (method === "POST") {
        const data = parseBody(
          Schema.Struct({
            name: Schema.String,
            trigger: Schema.String,
            steps: Schema.Array(
              Schema.Struct({ delayMs: Schema.Number, subject: Schema.String, body: Schema.String }),
            ),
          }),
          body,
        );
        const created = {
          id: nextId("camp"),
          tenantId: campRoot[1],
          name: data.name,
          trigger: data.trigger,
          steps: [...data.steps],
          createdAt: now,
          cancelledAt: null,
        };
        state.campaigns.unshift(created);
        return jsonResponse(created);
      }
    }
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/campaigns\/[^/]+\/(enroll|cancel)$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    // Automations
    const autoRoot = /^\/api\/organizations\/([^/]+)\/automations$/.exec(p);
    if (autoRoot) {
      if (method === "GET") return jsonResponse(state.automations);
      if (method === "POST") {
        const data = parseBody(
          Schema.Struct({ name: Schema.String, action: Schema.String, intervalMs: Schema.Number }),
          body,
        );
        const created = {
          id: nextId("auto"),
          tenantId: autoRoot[1],
          name: data.name,
          action: data.action,
          intervalMs: data.intervalMs,
          enabled: true,
          nextRunAt: now + data.intervalMs,
          createdAt: now,
        };
        state.automations.unshift(created);
        return jsonResponse(created);
      }
    }
    const autoRuns = /^\/api\/organizations\/[^/]+\/automations\/([^/]+)\/runs$/.exec(p);
    if (autoRuns && method === "GET") {
      return jsonResponse(state.automationRuns[autoRuns[1]] ?? []);
    }
    const autoItem = /^\/api\/organizations\/[^/]+\/automations\/([^/]+)$/.exec(p);
    if (autoItem && method === "PATCH") {
      const data = parseBody(Schema.Struct({ enabled: Schema.Boolean }), body);
      const found = state.automations.find((a) => a.id === autoItem[1]);
      if (found) found.enabled = data.enabled;
      return jsonResponse({ ok: true });
    }

    // Native Jobs & Deliveries
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/native-jobs$/.test(p)) {
      return jsonResponse(state.nativeJobs);
    }
    const njBudget = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget$/.exec(p);
    if (njBudget && method === "GET") {
      const found = state.nativeBudgets[njBudget[1]];
      return found
        ? jsonResponse(found)
        : errorResponse("NotFoundError", "Budget not found", 404);
    }
    const njApprove = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/approve$/.exec(p);
    if (njApprove && method === "POST") {
      const found = state.nativeBudgets[njApprove[1]];
      if (!found) return errorResponse("NotFoundError", "Budget not found", 404);
      const data = parseBody(
        Schema.Struct({ requestId: Schema.String, newBudgetCredits: Schema.Number }),
        body,
      );
      found.budget = {
        ...found.budget,
        limitCredits: data.newBudgetCredits,
        revision: found.budget.revision + 1,
        status: "active",
      };
      found.requests = found.requests.map((r) =>
        r.id === data.requestId
          ? { ...r, status: "approved" as const, approvedBudgetCredits: data.newBudgetCredits }
          : r,
      );
      return jsonResponse(found.budget);
    }
    const njReject = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/reject$/.exec(p);
    if (njReject && method === "POST") {
      const found = state.nativeBudgets[njReject[1]];
      if (!found) return errorResponse("NotFoundError", "Budget not found", 404);
      const data = parseBody(Schema.Struct({ requestId: Schema.String }), body);
      const request = found.requests.find((r) => r.id === data.requestId);
      if (!request) return errorResponse("NotFoundError", "Budget request not found", 404);
      const rejected = { ...request, status: "rejected" as const };
      found.requests = found.requests.map((r) => (r.id === rejected.id ? rejected : r));
      found.budget = { ...found.budget, status: "closed" };
      return jsonResponse(rejected);
    }
    const njReconcile = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/reconcile$/.exec(p);
    if (njReconcile && method === "POST") {
      const found = state.nativeBudgets[njReconcile[1]];
      if (!found) return errorResponse("NotFoundError", "Budget not found", 404);
      const data = parseBody(
        Schema.Struct({ actionId: Schema.String, actualCredits: Schema.Number }),
        body,
      );
      found.budget = {
        ...found.budget,
        spentCredits: found.budget.spentCredits + data.actualCredits,
        status: "active",
      };
      return jsonResponse(found.budget);
    }
    const njCancel = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/cancel$/.exec(p);
    if (njCancel && method === "POST") {
      const found = state.nativeJobs.find((j) => j.id === njCancel[1]);
      if (!found) return errorResponse("NotFoundError", "Native job not found", 404);
      found.status = "cancelled";
      return jsonResponse(found);
    }
    const njItem = /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)$/.exec(p);
    if (njItem && method === "GET") {
      const found = state.nativeJobs.find((j) => j.id === njItem[1]);
      return found
        ? jsonResponse(found)
        : errorResponse("NotFoundError", "Native job not found", 404);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/native-deliveries$/.test(p)) {
      return jsonResponse(state.nativeDeliveries);
    }
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/native-deliveries\/[^/]+\/replay$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    // Outbox / Audit jobs
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/jobs$/.test(p)) {
      return jsonResponse(state.jobs);
    }
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/jobs\/drain$/.test(p)) {
      return jsonResponse({ ok: true });
    }

    return errorResponse("NotFoundError", `Unhandled mock endpoint: ${method} ${p}`, 404);
  };

  return {
    layer: makeEdgeClientLive({
      baseUrl: "http://edge.test",
      fetch: mockFetch,
    }),
    state,
    requests,
  };
}
