import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import {
  TestAnimationFrames,
  TestGlobalEvents,
  TestHtmlHost,
} from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import type { StripeServiceShape } from "@/features/billing/stripe-mount";
import {
  createBillingTestState,
  respondToBilling,
  StripeServiceTest,
  type BillingTestState,
} from "@/features/billing/testing";
import type { AuthClientShape } from "@/lib/auth-client";
import { AppServicesLayer } from "@/app/layers";
import { AppRoute } from "@/lib/routes";
import { AuthClientTest, defaultTestSession } from "./testing/auth-client";
import {
  createDefaultEdgeTestState,
  EdgeClientTest,
  type EdgeTestRequest,
  type EdgeTestResponder,
  type EdgeTestState,
  type FeatureStatusValue,
} from "./testing/edge-client";
import { errorResponse, jsonResponse } from "./testing/responses";

export {
  AuthClientTest,
  createDefaultEdgeTestState,
  defaultTestSession,
  EdgeClientTest,
  errorResponse,
  jsonResponse,
  type EdgeTestRequest,
  type EdgeTestResponder,
  type EdgeTestState,
  type FeatureStatusValue,
};

export interface WebTestEnvOptions {
  readonly url?: string | undefined;
  readonly edge?: Partial<EdgeTestState> | undefined;
  readonly billing?: Partial<BillingTestState> | undefined;
  readonly customResponder?: EdgeTestResponder | undefined;
  readonly auth?: Partial<AuthClientShape> | undefined;
  readonly stripe?: Partial<StripeServiceShape> | undefined;
}

/**
 * Builds a deterministic Effect UI test layer backed by TestHost, TestHtmlHost,
 * TestGlobalEvents, TestAnimationFrames, in-memory Router, real EdgeApi client
 * decoding against EdgeClientTest, AuthClientTest, and StripeServiceTest.
 */
export function makeWebTestEnv(options: WebTestEnvOptions = {}) {
  const history = Router.memoryHistory(options.url ?? "/dashboard");
  const billing = createBillingTestState(options.billing);
  // 418 means "not mine": the test's own responder first, then each feature, then the shared fake API.
  const edge = EdgeClientTest(options.edge, async (request) => {
    const custom = await options.customResponder?.(request);
    if (custom !== undefined && custom.status !== 418) return custom;
    return (
      respondToBilling(billing, request) ?? new Response(null, { status: 418 })
    );
  });
  const authLayer = AuthClientTest(options.auth);
  const stripeLayer = StripeServiceTest(options.stripe);

  const servicesLayer = AppServicesLayer.pipe(
    Layer.provide(edge.layer),
    Layer.provide(authLayer),
    Layer.provideMerge(stripeLayer),
  );

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    TestGlobalEvents.layer,
    TestAnimationFrames.layer,
    Router.memory({ routes: AppRoute, history }),
    servicesLayer,
  );

  const provide = <A, E, R>(program: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Layer.build(layer).pipe(
        Effect.flatMap((services) => Effect.provide(program, services)),
      ),
    );

  /** The query string of every request to the list at the end of this path, oldest first. */
  const listRequests = (path: string) =>
    edge.requests
      .filter((request) => request.method === "GET" && request.pathname.endsWith(path))
      .map((request) => Object.fromEntries(request.searchParams));

  return {
    layer,
    provide,
    history,
    state: edge.state,
    billing,
    requests: edge.requests,
    listRequests,
  };
}
