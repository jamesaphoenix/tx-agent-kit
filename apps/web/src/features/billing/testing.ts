import { Effect, Layer, Schema } from "effect";
import { jsonResponse, parseBody } from "@/testing/responses";
import { StripeService, type StripeServiceShape } from "./stripe-mount";

export function StripeServiceTest(
  overrides: Partial<StripeServiceShape> = {},
): Layer.Layer<StripeService> {
  let seq = 0;
  return Layer.succeed(StripeService, {
    mountCard: ({ node }) =>
      Effect.sync(() => {
        const elementId = `test-stripe-card-${++seq}`;
        node.setAttribute("data-stripe-mounted", "true");
        node.setAttribute("data-stripe-element-id", elementId);
        return {
          elementId,
          unmount: () => {
            node.removeAttribute("data-stripe-mounted");
            node.removeAttribute("data-stripe-element-id");
          },
          destroy: () => {
            node.removeAttribute("data-stripe-mounted");
            node.removeAttribute("data-stripe-element-id");
          },
        };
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

/** Answers billing and credits requests, or undefined when the request belongs to another feature. */
export function respondToBilling(
  state: BillingTestState,
  request: {
    readonly method: string;
    readonly pathname: string;
    readonly body: string | null;
  },
): Response | undefined {
  const { method, pathname: p, body } = request;
  if (method === "POST" && /^\/api\/organizations\/[^/]+\/bootstrap$/.test(p)) {
    return jsonResponse(state.creditAccount);
  }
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
  return undefined;
}
