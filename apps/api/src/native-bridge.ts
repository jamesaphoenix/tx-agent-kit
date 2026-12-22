import {
  acceptNativeDelivery,
  executeNativeMeter,
  loadNativeDispatch,
  nativeJob,
  NativeMeterCommand,
  settleNativeJob,
} from "@tx-agent-kit/application";
import {
  bridgeAuthorized,
  observe,
  run,
  shardBindings,
  traceCarrier,
  validNativeMessage,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Schema } from "effect";

const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));

export type NativeBridgeEnv = AppEnv & {
  readonly onNativeWake?: (tenantId: string, jobId: string) => Promise<void>;
};

async function settleOrWake(
  env: NativeBridgeEnv,
  tenantId: string,
  jobId: string,
  request: Request,
) {
  if (env.onNativeWake) {
    await env.onNativeWake(tenantId, jobId);
    return;
  }
  await run(
    observe(
      settleNativeJob(env, tenantId, jobId),
      "native.bridge.settle",
      env,
      traceCarrier(request.headers),
    ),
  );
}

async function handleNativeBridge(
  request: Request,
  env: NativeBridgeEnv,
): Promise<Response> {
  if (
    env.TEMPORAL_ENABLED !== "true" ||
    !(await bridgeAuthorized(request, env.NATIVE_BRIDGE_SECRET))
  ) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const pathname = new URL(request.url).pathname;
  if (request.method === "GET" && pathname === "/api/internal/native/health") {
    try {
      await env.CONTROL_DB.prepare(
        "SELECT 1 FROM tenant_locations LIMIT 0",
      ).all();
      await Promise.all(
        Object.values(shardBindings(env)).map((database) =>
          database.prepare("SELECT 1 FROM native_jobs LIMIT 0").all(),
        ),
      );
      return Response.json({ ok: true });
    } catch {
      return Response.json({ ok: false }, { status: 503 });
    }
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  let body: Schema.Json;
  try {
    body = decodeJson(await request.text());
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!validNativeMessage(body)) {
    return Response.json(
      { error: "Invalid native event reference" },
      { status: 400 },
    );
  }
  const action = pathname.split("/").at(-1);
  try {
    if (action === "meter") {
      let command;
      try {
        command = Schema.decodeUnknownSync(NativeMeterCommand)(body);
      } catch {
        return Response.json(
          { error: "Invalid meter command" },
          { status: 400 },
        );
      }
      return Response.json(
        await run(
          observe(
            executeNativeMeter(env, body, command),
            "native.meter",
            env,
            traceCarrier(request.headers),
          ),
        ),
      );
    }
    if (
      action !== "load" &&
      action !== "accepted" &&
      action !== "complete" &&
      action !== "wake"
    ) {
      return new Response(null, { status: 404 });
    }
    const dispatch = await run(
      observe(
        loadNativeDispatch(env, body),
        "native.bridge.load",
        env,
        traceCarrier(request.headers),
      ),
    );
    if (action === "load") return Response.json(dispatch);
    if (action === "accepted") {
      await run(
        observe(
          acceptNativeDelivery(env, body),
          "native.bridge.accept",
          env,
          traceCarrier(request.headers),
        ),
      );
      return Response.json({ ok: true });
    }
    if (action === "complete") {
      if (dispatch.event.type !== "native.requested") {
        return Response.json(
          { error: "Invalid completion reference" },
          { status: 409 },
        );
      }
      let value;
      try {
        value = Schema.decodeUnknownSync(
          Schema.Struct({
            status: Schema.Literals(["succeeded", "failed"]),
            result: Schema.JsonObject,
          }),
        )(body);
      } catch {
        return Response.json({ error: "Invalid result" }, { status: 400 });
      }
      const job = await run(
        observe(
          nativeJob(env, body.tenantId, (s) =>
            s.complete(dispatch.job.id, value.status, value.result),
          ),
          "native.bridge.complete",
          env,
          traceCarrier(request.headers),
        ),
      );
      await settleOrWake(env, body.tenantId, job.id, request);
      return Response.json(job);
    }
    if (action === "wake") {
      if (dispatch.event.type !== "native.completed") {
        return Response.json(
          { error: "Invalid wake reference" },
          { status: 409 },
        );
      }
      await settleOrWake(env, body.tenantId, dispatch.job.id, request);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return Response.json(
      { error: "Native bridge operation failed" },
      {
        status:
          code === "not_found"
            ? 404
            : code === "conflict" || code === "invalid"
              ? 409
              : 503,
      },
    );
  }
}

export const nativeBridge = handleNativeBridge;
