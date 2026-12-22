import {
  Credits,
  inTenantDatabase,
  nativeJob,
  placeTenant,
  prepareNativeJob,
  resolveTenant,
} from "@tx-agent-kit/application";
import { nativeEventId, run, type JsonValue } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Schema } from "effect";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startApiServer, type ApiServerHandle } from "../server";
import { nativeBridge } from "./native-bridge";

const secret = "test-native-bridge-secret-at-least-32-characters";
let server: ApiServerHandle;

const makeBridgeEnv = () => ({
  ...env,
  TEMPORAL_ENABLED: "true",
  NATIVE_BRIDGE_SECRET: secret,
});

beforeAll(async () => {
  server = await startApiServer(makeBridgeEnv(), {
    port: 0,
    host: "127.0.0.1",
  });
});

afterAll(async () => {
  await server?.close();
});

const fixture = async () => {
  const bridgeEnv = makeBridgeEnv();
  const tenantId = crypto.randomUUID();
  const id = crypto.randomUUID();
  await run(placeTenant(env, tenantId, "shard-0"));
  await run(
    inTenantDatabase(
      env,
      env.SHARD_0,
      tenantId,
      Credits.use((s) => s.grant("fixture", 20)),
      Credits.Live,
    ),
  );
  await run(
    nativeJob(bridgeEnv, tenantId, (s) =>
      s.request({
        id,
        target: "rendering",
        kind: "smoke",
        input: {},
        credits: 1,
        deadlineAt: Date.now() + 60000,
      }),
    ),
  );
  await run(prepareNativeJob(bridgeEnv, tenantId, id));
  const { placement } = await run(resolveTenant(bridgeEnv, tenantId));
  return {
    tenantId,
    id,
    message: {
      eventId: nativeEventId("requested", tenantId, id),
      tenantId,
      databaseId: placement.databaseId,
    },
  };
};

const postBridge = (action: string, body: JsonValue, token = secret) =>
  fetch(`${server.url}/api/internal/native/${action}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

it("authenticates native bridge calls over real HTTP and uses stored targets and placement", async () => {
  const health = await fetch(`${server.url}/api/internal/native/health`, {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true });

  const { message } = await fixture();
  expect((await postBridge("load", message, "wrong")).status).toBe(401);

  const response = await postBridge("load", {
    ...message,
    target: "agent-runtime",
  });
  expect(response.status).toBe(200);
  expect(
    Schema.decodeUnknownSync(
      Schema.Struct({ job: Schema.Struct({ target: Schema.String }) }),
    )(await response.json()).job.target,
  ).toBe("rendering");

  expect(
    (await postBridge("load", { ...message, databaseId: "wrong" })).status,
  ).toBe(409);

  expect(
    (
      await postBridge("load", {
        ...message,
        tenantId: crypto.randomUUID(),
      })
    ).status,
  ).toBe(503);
});

it("completes and settles a native job idempotently over real HTTP", async () => {
  const { tenantId, id, message } = await fixture();
  const completed = await postBridge("complete", {
    ...message,
    status: "succeeded",
    result: { ok: true },
  });
  expect(completed.status).toBe(200);
  const accountAfterComplete = await run(
    inTenantDatabase(
      env,
      env.SHARD_0,
      tenantId,
      Credits.use((s) => s.account()),
      Credits.Live,
    ),
  );
  expect(accountAfterComplete.balance).toBe(19);

  // Repeat wake on the completed event must be idempotent and never double-charge.
  const wakeBody = {
    ...message,
    eventId: nativeEventId("completed", tenantId, id),
  };
  expect((await postBridge("wake", wakeBody)).status).toBe(200);

  const accountAfterWake = await run(
    inTenantDatabase(
      env,
      env.SHARD_0,
      tenantId,
      Credits.use((s) => s.account()),
      Credits.Live,
    ),
  );
  expect(accountAfterWake.balance).toBe(19);

  const onNativeWake = vi.fn(async () => {});
  const hookRes = await nativeBridge(
    new Request("http://localhost/api/internal/native/wake", {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(wakeBody),
    }),
    { ...makeBridgeEnv(), onNativeWake },
  );
  expect(hookRes.status).toBe(200);
  expect(onNativeWake).toHaveBeenCalledWith(tenantId, id);
});

it("returns 400 when NativeMeterCommand payload is invalid instead of 503", async () => {
  const { message } = await fixture();
  const response = await postBridge("meter", {
    ...message,
    action: "invalid-action",
  });
  expect(response.status).toBe(400);
});
