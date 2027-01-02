import { failureResponse } from "@tx-agent-kit/runtime/errors";
import type { Layer } from "effect";
import { makeAppClientLive, type AppClient } from "@/lib/app-client";
import {
  createDefaultAppTestState,
  type AppTestRequest,
  type AppTestResponder,
  type AppTestState,
  type FeatureStatusValue,
  type MockHandlerContext,
  type MockRouteHandler,
} from "./app-client-state";
import {
  handleMembersAndApiKeys,
  handleOrganizationsAndWorkspaces,
  handleSystemAndAdmin,
} from "./handlers-org";
import {
  handleFeaturesAndFeedback,
  handleMessagingAndAutomations,
  handleNativeJobsAndOutbox,
} from "./handlers-product";

export {
  createDefaultAppTestState,
  type AppTestRequest,
  type AppTestResponder,
  type AppTestState,
  type FeatureStatusValue,
};

const ROUTE_HANDLERS: ReadonlyArray<MockRouteHandler> = [
  handleSystemAndAdmin,
  handleOrganizationsAndWorkspaces,
  handleMembersAndApiKeys,
  handleFeaturesAndFeedback,
  handleMessagingAndAutomations,
  handleNativeJobsAndOutbox,
];

function extractRawUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

async function extractRequestBody(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1],
  method: string,
): Promise<string | null> {
  if (typeof init?.body === "string") return init.body;
  if (init?.body instanceof Uint8Array) {
    return new TextDecoder().decode(init.body);
  }
  if (init?.body instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(init.body));
  }
  if (input instanceof Request && method !== "GET" && method !== "HEAD") {
    return input.clone().text();
  }
  return null;
}

async function buildTestRequest(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1],
): Promise<AppTestRequest> {
  const url = new URL(extractRawUrl(input), "http://app.test");
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const body = await extractRequestBody(input, init, method);
  return {
    method,
    pathname: url.pathname,
    searchParams: url.searchParams,
    body,
    headers,
  };
}

/**
 * In-memory AppClient Layer backed by real `makeAppClient` + `AppApi` schema decoding.
 * Supports stateful CRUD mutations for realistic HtmlPlay integration tests with zero network I/O.
 */
export function AppClientTest(
  overrides: Partial<AppTestState> = {},
  customResponder?: AppTestResponder,
): {
  readonly layer: Layer.Layer<AppClient>;
  readonly state: AppTestState;
  readonly requests: Array<AppTestRequest>;
} {
  const state = createDefaultAppTestState(overrides);
  const requests: Array<AppTestRequest> = [];
  let seq = 100;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;
  const patch = (update: Partial<AppTestState>) => {
    Object.assign(state, update);
  };

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const req = await buildTestRequest(input, init);
    requests.push(req);

    if (customResponder) {
      const maybe = await customResponder(req);
      if (maybe.status !== 418) return maybe;
    }

    const now = Date.now();
    const ctx: MockHandlerContext = {
      state,
      patch,
      nextId,
      now,
      iso: new Date(now).toISOString(),
    };

    for (const handler of ROUTE_HANDLERS) {
      const response = handler(ctx, req);
      if (response !== undefined) return response;
    }

    return failureResponse(
      "not_found",
      `Unhandled mock endpoint: ${req.method} ${req.pathname}`,
    );
  };

  return {
    layer: makeAppClientLive({
      baseUrl: "http://app.test",
      fetch: mockFetch,
    }),
    state,
    requests,
  };
}
