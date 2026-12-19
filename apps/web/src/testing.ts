import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import {
  TestAnimationFrames,
  TestGlobalEvents,
  TestHtmlHost,
} from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import type { AuthClientShape } from "@/lib/auth-client";
import type { StripeServiceShape } from "@/lib/stripe-mount";
import { AppServicesLayer } from "@/queries";
import { AppRoute } from "@/routes";
import { AuthClientTest, defaultTestSession } from "./testing/auth-client";
import {
  createDefaultEdgeTestState,
  EdgeClientTest,
  errorResponse,
  jsonResponse,
  type EdgeTestRequest,
  type EdgeTestResponder,
  type EdgeTestState,
  type FeatureStatusValue,
} from "./testing/edge-client";
import { StripeServiceTest } from "./testing/stripe";

export {
  AuthClientTest,
  createDefaultEdgeTestState,
  defaultTestSession,
  EdgeClientTest,
  errorResponse,
  jsonResponse,
  StripeServiceTest,
  type EdgeTestRequest,
  type EdgeTestResponder,
  type EdgeTestState,
  type FeatureStatusValue,
};

export interface WebTestEnvOptions {
  readonly url?: string | undefined;
  readonly edge?: Partial<EdgeTestState> | undefined;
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
  const edge = EdgeClientTest(options.edge, options.customResponder);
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

  return {
    layer,
    provide,
    history,
    state: edge.state,
    requests: edge.requests,
  };
}
