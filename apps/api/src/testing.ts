// Test-only: people who are signed in to this API, inside the test process.
import { makeEdgeClient } from "@tx-agent-kit/application/api";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { createApiFetchHandler } from "./router";

/** Signs up a person with a new organization, and returns the typed client they use. */
export const signIn = (env: AppEnv, email = `${crypto.randomUUID()}@example.test`) =>
  Effect.gen(function* () {
    const { actor, organization, workspaces } = yield* createTenantScenario(env, { email });
    const headers = Object.fromEntries(actor.headers);
    const handle = createApiFetchHandler(env);
    const callApi: typeof globalThis.fetch = (input, init) => handle(new Request(input, init));
    const client = yield* makeEdgeClient("http://localhost:3310", { headers, fetch: callApi });
    return { client, callApi, headers, tenantId: organization.id, workspaceId: workspaces[0].id };
  });
