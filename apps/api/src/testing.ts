// Test-only: this API and the people who use it, inside the test process.
import { makeEdgeClient } from "@tx-agent-kit/application/api";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { Effect, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { createApiFetchHandler } from "./router";
import { apiServer } from "./server";

/** Starts the HTTP server of the API on a free port. */
export const startServer = async (env: AppEnv) => {
  const server = ManagedRuntime.make(apiServer(env, { port: 0, host: "127.0.0.1" }));
  const url = await server.runPromise(HttpServer.addressFormattedWith(Effect.succeed));
  return { url, close: () => server.dispose() };
};

/** Sends requests to the API without a server in between. */
export const apiFetch = (env: AppEnv): typeof globalThis.fetch => {
  const handle = createApiFetchHandler(env);
  return (input, init) => handle(new Request(input, init));
};

/** Signs up a person with a new organization, and returns the typed client they use. */
export const signIn = (env: AppEnv, email = `${crypto.randomUUID()}@example.test`) =>
  Effect.gen(function* () {
    const { actor, organization, workspaces } = yield* createTenantScenario(env, { email });
    const headers = Object.fromEntries(actor.headers);
    const callApi = apiFetch(env);
    const client = yield* makeEdgeClient("http://localhost:3310", { headers, fetch: callApi });
    return { client, callApi, headers, tenantId: organization.id, workspaceId: workspaces[0].id };
  });
