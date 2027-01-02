import { Effect, Layer, Schema } from "effect";
import { jsonResponse, pageResponse, parseBody } from "@/testing/responses";
import { StripeService, type StripeServiceShape } from "./stripe-mount";

export function StripeServiceTest(
  overrides: Partial<StripeServiceShape> = {},
): Layer.Layer<StripeService> {
  return Layer.succeed(StripeService, {
    mountCard: () =>
      Effect.succeed({
        elementId: "test-stripe-card",
        unmount: () => undefined,
        destroy: () => undefined,
      }),
    confirmCardPayment: () => Effect.void,
    ...overrides,
  });
}

/** What the fake API returns for billing and credits. Tests override fields to set up a case. */
export interface BillingTestState {
  creditAccount: {
    tenantId: string;
    balance: number;
    frozen: boolean;
    spendCap: number | null;
    createdAt: number;
    usedCredits: number;
  };
  creditLedger: Array<{
    id: string;
    tenantId: string;
    reference: string;
    amount: number;
    kind: "grant" | "reserve" | "settle" | "release" | "refund";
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
}

export function createBillingTestState(
  overrides: Partial<BillingTestState> = {},
): BillingTestState {
  const now = 1760000000000;
  return {
    creditAccount: {
      tenantId: "org-1",
      balance: 2500,
      frozen: false,
      spendCap: 5000,
      createdAt: now,
      usedCredits: 0,
    },
    creditLedger: [],
    subscription: [
      {
        tenantId: "org-1",
        status: "active",
        priceId: "price_pro",
        updatedAt: now,
      },
    ],
    billingCapabilities: {
      checkoutAvailable: false,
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
    ...overrides,
  };
}

interface BillingMockRequest {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly body: string | null;
}

const SpendCapPayload = Schema.Struct({
  amount: Schema.NullOr(Schema.Number),
});

const RechargePayload = Schema.Struct({
  enabled: Schema.Boolean,
  threshold: Schema.Number,
  monthlyLimitCents: Schema.Number,
});

/** Creates a stateful fake responder for billing and credits endpoints. */
export function createBillingMock(
  overrides: Partial<BillingTestState> = {},
): {
  readonly state: BillingTestState;
  readonly respond: (request: BillingMockRequest) => Response | undefined;
} {
  const state = createBillingTestState(overrides);

  const matchCreditsRoute = (
    request: BillingMockRequest,
  ): Response | undefined => {
    const { method, pathname: p, body } = request;
    if (method === "POST" && /^\/api\/organizations\/[^/]+\/bootstrap$/.test(p)) {
      return jsonResponse(state.creditAccount);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/credits$/.test(p)) {
      return jsonResponse(state.creditAccount);
    }
    if (method === "GET" && /^\/api\/organizations\/[^/]+\/credits\/ledger$/.test(p)) {
      return pageResponse(state.creditLedger, request.searchParams);
    }
    if (method === "PATCH" && /^\/api\/organizations\/[^/]+\/credits\/cap$/.test(p)) {
      const data = parseBody(SpendCapPayload, body);
      state.creditAccount = { ...state.creditAccount, spendCap: data.amount };
      return jsonResponse(state.creditAccount);
    }
    return undefined;
  };

  const matchBillingRoute = (
    request: BillingMockRequest,
  ): Response | undefined => {
    const { method, pathname: p, body } = request;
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
      const data = parseBody(RechargePayload, body);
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
    return undefined;
  };

  const respond = (request: BillingMockRequest): Response | undefined =>
    matchCreditsRoute(request) ?? matchBillingRoute(request);

  return { state, respond };
}
