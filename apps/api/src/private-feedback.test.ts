import {
  applyStripeEvent,
  createEmailFeedbackToken,
  deriveMcpTools,
  operations,
  protocolRoutes,
} from "@tx-agent-kit/application";
import {
  DatabaseBinding,
  createMemoryKv,
  createMemoryObjectStore,
  createNoopQueue,
  createNoopWorkflow,
  run,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import type Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { createApiFetchHandler } from "./index";

interface FakeFeedbackStore {
  users: Array<{ id: string; email: string; name: string }>;
  feedback_requests: Array<{
    id: string;
    userId: string;
    title: string;
    description: string;
    status: "open" | "planned" | "in_progress" | "done" | "declined";
    createdAt: number;
    voteCount?: number;
  }>;
  feedback_reports: Array<{
    id: string;
    category: "bug" | "feedback" | "feature_request";
    message: string;
    route: string | null;
    viewport: string | null;
    posthogReplayUrl: string | null;
    actorEmail: string | null;
    actorName: string | null;
    userId: string | null;
    status: "new" | "reviewed" | "resolved" | "ignored";
    createdAt: number;
    updatedAt: number;
  }>;
  feedback_email_responses: Array<{
    id: string;
    userId: string;
    email: string | null;
    source: "trial_exit" | "cancellation" | "check_in";
    reason: string;
    details: string | null;
    createdAt: number;
    updatedAt: number;
  }>;
  feedback_cancellation_details: Array<{
    id: string;
    stripeSubscriptionId: string;
    userId: string | null;
    organizationId: string;
    reason: string | null;
    feedback: string | null;
    comment: string | null;
    canceledAt: number | null;
    createdAt: number;
    updatedAt: number;
  }>;
  feedback_ratings: Array<{
    id: string;
    surface: string;
    targetKey: string;
    userId: string;
    rating: number;
    reasonTag: string | null;
    note: string | null;
    createdAt: number;
    updatedAt: number;
  }>;
  feedback_triage_states: Array<{
    source: "feature_request" | "support_report" | "email_exit" | "stripe_cancel";
    itemId: string;
    status: "new" | "reviewed" | "resolved" | "ignored";
    triageNote: string | null;
    linearIssueUrl: string | null;
    updatedBy: string | null;
    updatedAt: number;
  }>;
  billing_webhook_events: Array<{ id: string; type: string; createdAt: number }>;
  subscriptions: Array<{
    tenantId: string;
    stripeCustomerId: string;
    stripeSubscriptionId: string | null;
    status: string;
    priceId: string | null;
    updatedAt: number;
  }>;
}

function tableKeyFromDrizzleTable(tbl: object): string {
  for (const sym of Object.getOwnPropertySymbols(tbl)) {
    if (String(sym).includes("drizzle:Name")) {
      const value = (tbl as Record<symbol, string>)[sym];
      if (typeof value === "string") return value;
    }
  }
  return "";
}

function makeFakeControlDb(store: FakeFeedbackStore): DatabaseBinding {
  const getTableRows = (name: string): Array<Record<string, string | number | boolean | null>> => {
    switch (name) {
      case "user":
        return store.users as Array<Record<string, string | number | boolean | null>>;
      case "feedback_requests":
        return store.feedback_requests.map((r) => ({
          ...r,
          voteCount: r.voteCount ?? 0,
        }));
      case "feedback_reports":
        return store.feedback_reports as Array<Record<string, string | number | boolean | null>>;
      case "feedback_email_responses":
        return store.feedback_email_responses as Array<Record<string, string | number | boolean | null>>;
      case "feedback_cancellation_details":
        return store.feedback_cancellation_details as Array<Record<string, string | number | boolean | null>>;
      case "feedback_ratings":
        return store.feedback_ratings as Array<Record<string, string | number | boolean | null>>;
      case "feedback_triage_states":
        return store.feedback_triage_states as Array<Record<string, string | number | boolean | null>>;
      case "billing_webhook_events":
        return store.billing_webhook_events as Array<Record<string, string | number | boolean | null>>;
      case "subscriptions":
        return store.subscriptions as Array<Record<string, string | number | boolean | null>>;
      default:
        return [];
    }
  };

  const makeSelectChain = (tableName: string) => {
    const promise = Promise.resolve(getTableRows(tableName));
    const chain = Object.assign(promise, {
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
    });
    return chain;
  };

  const client = {
    select: () => ({
      from: (tbl: object) => makeSelectChain(tableKeyFromDrizzleTable(tbl)),
    }),
    insert: (tbl: object) => {
      const name = tableKeyFromDrizzleTable(tbl);
      return {
        values: (row: Record<string, string | number | boolean | null>) => {
          const applyInsert = () => {
            if (name === "feedback_triage_states") {
              const typed = row as FakeFeedbackStore["feedback_triage_states"][number];
              const idx = store.feedback_triage_states.findIndex(
                (item) =>
                  item.source === typed.source && item.itemId === typed.itemId,
              );
              if (idx >= 0) store.feedback_triage_states[idx] = typed;
              else store.feedback_triage_states.push(typed);
            } else if (name === "feedback_email_responses") {
              const typed = row as FakeFeedbackStore["feedback_email_responses"][number];
              const idx = store.feedback_email_responses.findIndex(
                (item) =>
                  item.userId === typed.userId && item.source === typed.source,
              );
              if (idx >= 0) store.feedback_email_responses[idx] = typed;
              else store.feedback_email_responses.push(typed);
            } else if (name === "feedback_cancellation_details") {
              const typed =
                row as FakeFeedbackStore["feedback_cancellation_details"][number];
              const idx = store.feedback_cancellation_details.findIndex(
                (item) =>
                  item.stripeSubscriptionId === typed.stripeSubscriptionId,
              );
              if (idx >= 0) store.feedback_cancellation_details[idx] = typed;
              else store.feedback_cancellation_details.push(typed);
            } else if (name === "billing_webhook_events") {
              store.billing_webhook_events.push(
                row as FakeFeedbackStore["billing_webhook_events"][number],
              );
            } else if (name === "subscriptions") {
              const typed = row as FakeFeedbackStore["subscriptions"][number];
              const idx = store.subscriptions.findIndex(
                (s) => s.tenantId === typed.tenantId,
              );
              if (idx >= 0) store.subscriptions[idx] = typed;
              else store.subscriptions.push(typed);
            }
            return [row];
          };
          const inserted = applyInsert();
          const promise = Promise.resolve(inserted);
          const chain = Object.assign(promise, {
            onConflictDoNothing: () => chain,
            onConflictDoUpdate: () => chain,
            returning: () => promise,
          });
          return chain;
        },
      };
    },
    update: (tbl: object) => {
      const name = tableKeyFromDrizzleTable(tbl);
      return {
        set: (patch: Record<string, string | number | boolean | null>) => ({
          where: () => {
            if (name === "feedback_reports" && store.feedback_reports[0]) {
              const status = patch.status;
              if (
                status === "new" ||
                status === "reviewed" ||
                status === "resolved" ||
                status === "ignored"
              ) {
                store.feedback_reports[0].status = status;
              }
              if (typeof patch.updatedAt === "number") {
                store.feedback_reports[0].updatedAt = patch.updatedAt;
              }
            }
            return Promise.resolve([]);
          },
        }),
      };
    },
  };

  return Object.assign(
    Object.create(DatabaseBinding.prototype) as DatabaseBinding,
    { client },
  );
}

function makeEnv(
  store: FakeFeedbackStore,
  overrides: Partial<AppEnv> = {},
): AppEnv {
  const controlDb = makeFakeControlDb(store);
  return {
    CONTROL_DB: controlDb,
    SHARD_0: controlDb,
    SHARD_1: controlDb,
    JOBS: createNoopQueue(),
    EVENTS: createNoopWorkflow(),
    MAINTENANCE: createNoopWorkflow(),
    BUCKET: createMemoryObjectStore(),
    KV: createMemoryKv(),
    APP_URL: "http://127.0.0.1:4000",
    AUTH_SECRET: "unit-test-secret-at-least-32-characters",
    DEFAULT_SHARD: "shard-0",
    ENVIRONMENT: "local",
    FEEDBACK_APP_ID: "starter-app",
    ...overrides,
  };
}

function makeSeedStore(): FakeFeedbackStore {
  const now = Date.now();
  return {
    users: [{ id: "user-1", email: "alice@example.com", name: "Alice Founder" }],
    feedback_requests: [
      {
        id: "req-1",
        userId: "user-1",
        title: "CSV export",
        description: "Export reports as CSV.",
        status: "open",
        createdAt: now - 3600_000,
        voteCount: 3,
      },
    ],
    feedback_reports: [
      {
        id: "rep-1",
        category: "bug",
        message: "Dashboard chart clipped on narrow viewport.",
        route: "/dashboard",
        viewport: "390x844",
        posthogReplayUrl: "https://eu.posthog.com/replay/123",
        actorEmail: "alice@example.com",
        actorName: "Alice Founder",
        userId: "user-1",
        status: "new",
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
    ],
    feedback_email_responses: [],
    feedback_cancellation_details: [],
    feedback_ratings: [
      {
        id: "rat-1",
        surface: "ai_output",
        targetKey: "summary",
        userId: "user-1",
        rating: 5,
        reasonTag: "helpful",
        note: "Spot on",
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
    ],
    feedback_triage_states: [],
    billing_webhook_events: [],
    subscriptions: [],
  };
}

describe("Private Feedback API, Email Feedback routes, and Stripe cancellation capture", () => {
  it("excludes /v1/private/feedback/* and /v1/email/feedback from public MCP/CLI agent surfaces", () => {
    const tools = deriveMcpTools();
    expect(tools.some((t) => t.path.startsWith("/v1/private/feedback"))).toBe(
      false,
    );
    expect(tools.some((t) => t.path === "/v1/email/feedback")).toBe(false);
    expect(
      operations.some((op) => op.path.startsWith("/v1/private/feedback")),
    ).toBe(false);
    expect(
      protocolRoutes.some((r) => r.path === "/v1/private/feedback/*"),
    ).toBe(true);
    expect(protocolRoutes.some((r) => r.path === "/v1/email/feedback")).toBe(
      true,
    );
  });

  it("fails closed with 503 when FEEDBACK_API_TOKEN is unset or empty, and 401 on missing/wrong Bearer token", async () => {
    const unconfiguredHandler = createApiFetchHandler(
      makeEnv(makeSeedStore()),
    );
    const res503 = await unconfiguredHandler(
      new Request("http://127.0.0.1/v1/private/feedback/summary", {
        headers: { authorization: "Bearer anything" },
      }),
    );
    expect(res503.status).toBe(503);

    const configuredHandler = createApiFetchHandler(
      makeEnv(makeSeedStore(), {
        FEEDBACK_API_TOKEN: "super-secret-feedback-hub-token",
      }),
    );
    const missingAuth = await configuredHandler(
      new Request("http://127.0.0.1/v1/private/feedback/summary"),
    );
    expect(missingAuth.status).toBe(401);

    const wrongAuth = await configuredHandler(
      new Request("http://127.0.0.1/v1/private/feedback/summary", {
        headers: { authorization: "Bearer wrong-token" },
      }),
    );
    expect(wrongAuth.status).toBe(401);
  });

  it("serves summary, items with PII redaction, rankings, and triage sync with 200 when authorized", async () => {
    const store = makeSeedStore();
    const token = "super-secret-feedback-hub-token";
    const handler = createApiFetchHandler(
      makeEnv(store, { FEEDBACK_API_TOKEN: token }),
    );
    const headers = { authorization: `Bearer ${token}` };

    // Summary
    const summaryRes = await handler(
      new Request(
        "http://127.0.0.1/v1/private/feedback/summary?since=30d&redactPii=true",
        { headers },
      ),
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      app: string;
      totals: { totalItems: number; untriagedCount: number };
      highlights: {
        latestNegative: Array<{
          actorEmail: string | null;
          actorName: string | null;
        }>;
      };
    };
    expect(summary.app).toBe("starter-app");
    expect(summary.totals.totalItems).toBe(2);
    expect(summary.totals.untriagedCount).toBe(2);
    expect(summary.highlights.latestNegative[0]?.actorEmail).toBe(
      "a***@example.com",
    );
    expect(summary.highlights.latestNegative[0]?.actorName).toBeNull();

    // Items (unredacted vs redacted)
    const itemsRes = await handler(
      new Request(
        "http://127.0.0.1/v1/private/feedback/items?source=support_report&redactPii=false",
        { headers },
      ),
    );
    expect(itemsRes.status).toBe(200);
    const itemsPayload = (await itemsRes.json()) as {
      app: string;
      totalMatching: number;
      items: Array<{
        id: string;
        actorEmail: string | null;
        actorName: string | null;
      }>;
    };
    expect(itemsPayload.totalMatching).toBe(1);
    expect(itemsPayload.items[0]?.actorEmail).toBe("alice@example.com");
    expect(itemsPayload.items[0]?.actorName).toBe("Alice Founder");

    // Rankings
    const rankingsRes = await handler(
      new Request("http://127.0.0.1/v1/private/feedback/rankings?since=all", {
        headers,
      }),
    );
    expect(rankingsRes.status).toBe(200);
    const rankings = (await rankingsRes.json()) as {
      app: string;
      kind: string;
      totalVotes: number;
      items: Array<{ key: string; averageRating: number }>;
    };
    expect(rankings.app).toBe("starter-app");
    expect(rankings.kind).toBe("ratings");
    expect(rankings.totalVotes).toBe(1);
    expect(rankings.items[0]?.key).toBe("ai_output:summary");
    expect(rankings.items[0]?.averageRating).toBe(5);

    // Triage PATCH syncs feedback_triage_states AND feedback_reports.status
    const triageRes = await handler(
      new Request(
        "http://127.0.0.1/v1/private/feedback/items/support_report/rep-1",
        {
          method: "PATCH",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            status: "resolved",
            triageNote: "Fixed responsive chart overflow",
            linearIssueUrl: "https://linear.app/jud/issue/JUD-42",
          }),
        },
      ),
    );
    expect(triageRes.status).toBe(200);
    const triaged = (await triageRes.json()) as {
      updated: boolean;
      status: string;
      triageNote: string | null;
      linearIssueUrl: string | null;
    };
    expect(triaged.updated).toBe(true);
    expect(triaged.status).toBe("resolved");
    expect(triaged.triageNote).toBe("Fixed responsive chart overflow");
    expect(triaged.linearIssueUrl).toBe("https://linear.app/jud/issue/JUD-42");
    expect(store.feedback_reports[0]?.status).toBe("resolved");

    // Rejects empty triage payload with 400
    const badTriage = await handler(
      new Request(
        "http://127.0.0.1/v1/private/feedback/items/support_report/rep-1",
        {
          method: "PATCH",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
    );
    expect(badTriage.status).toBe(400);
  });

  it("handles public 1-click /v1/email/feedback GET and POST with signed tokens", async () => {
    const store = makeSeedStore();
    const env = makeEnv(store);
    const handler = createApiFetchHandler(env);

    const badGet = await handler(
      new Request("http://127.0.0.1/v1/email/feedback?token=tampered"),
    );
    expect(badGet.status).toBe(400);

    const token = createEmailFeedbackToken(
      {
        userId: "user-1",
        email: "alice@example.com",
        source: "trial_exit",
      },
      env.AUTH_SECRET,
    );

    const goodGet = await handler(
      new Request(
        `http://127.0.0.1/v1/email/feedback?token=${encodeURIComponent(token)}`,
      ),
    );
    expect(goodGet.status).toBe(200);
    const session = (await goodGet.json()) as {
      valid: boolean;
      source: string;
      reasons: Array<{ reason: string }>;
    };
    expect(session.valid).toBe(true);
    expect(session.source).toBe("trial_exit");
    expect(session.reasons.length).toBeGreaterThan(0);

    const postRes = await handler(
      new Request("http://127.0.0.1/v1/email/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          reason: "too_expensive",
          details: "Would love a solo plan.",
        }),
      }),
    );
    expect(postRes.status).toBe(200);
    expect(store.feedback_email_responses).toHaveLength(1);
    expect(store.feedback_email_responses[0]?.reason).toBe("too_expensive");
    expect(store.feedback_email_responses[0]?.details).toBe(
      "Would love a solo plan.",
    );
  });

  it("captures Stripe subscription.cancellation_details in applyStripeEvent", async () => {
    const store = makeSeedStore();
    const env = makeEnv(store);
    const buildEvent = <Data>(type: Stripe.Event.Type, data: Data) =>
      ({
        id: "evt_cancel_1",
        object: "event",
        api_version: null,
        livemode: false,
        pending_webhooks: 0,
        request: null,
        type,
        created: 1_760_000_000,
        data: { object: data },
      }) as Stripe.Event;

    const event = buildEvent("customer.subscription.updated", {
      id: "sub_123",
      customer: "cus_123",
      status: "active",
      cancel_at_period_end: true,
      canceled_at: 1_760_000_000,
      metadata: { tenantId: "org-1", userId: "user-1" },
      items: { data: [{ price: { id: "price_pro" } }] },
      cancellation_details: {
        reason: "cancellation_requested",
        feedback: "missing_features",
        comment: "Needed SSO before renewing.",
      },
    });

    await run(applyStripeEvent(env, event));

    expect(store.feedback_cancellation_details).toHaveLength(1);
    expect(store.feedback_cancellation_details[0]).toMatchObject({
      stripeSubscriptionId: "sub_123",
      organizationId: "org-1",
      userId: "user-1",
      reason: "cancellation_requested",
      feedback: "missing_features",
      comment: "Needed SSO before renewing.",
    });
  });
});
