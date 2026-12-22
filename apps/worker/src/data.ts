import {
  executeNativeMeter,
  loadNativeDispatch,
  nativeJob,
  type NativeDispatch,
  type NativeMeterCommand,
  type NativeMeterResult,
} from "@tx-agent-kit/application";
import {
  assertLocalEndpoint,
  nativeEventId,
  observe,
  openDatabaseBindings,
  run,
  traceCarrier,
  type DatabaseEnv,
  type JsonObject,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";
import type { NativeConfig } from "./config";
import { nativeTraceHeaders } from "./telemetry";

export type NativeDatabaseUrls = Readonly<
  Record<"CONTROL_DB" | "SHARD_0" | "SHARD_1", string>
>;

type DatabaseHandle = ReturnType<typeof openDatabaseBindings>;
type OpenBindings = (urls: NativeDatabaseUrls) => DatabaseHandle;

export interface NativeDatabasePoolRegistry {
  readonly get: (urls: NativeDatabaseUrls) => DatabaseEnv;
  readonly size: () => number;
  readonly closeAll: () => Effect.Effect<void>;
}

const poolKey = (urls: NativeDatabaseUrls): string =>
  `${urls.CONTROL_DB}\0${urls.SHARD_0}\0${urls.SHARD_1}`;

export const createNativeDatabasePoolRegistry = (
  open: OpenBindings = openDatabaseBindings,
): NativeDatabasePoolRegistry => {
  const cache = new Map<string, DatabaseHandle>();
  return {
    get: (urls) => {
      const key = poolKey(urls);
      let handle = cache.get(key);
      if (!handle) {
        handle = open(urls);
        cache.set(key, handle);
      }
      return handle.env;
    },
    size: () => cache.size,
    closeAll: () =>
      Effect.promise(async () => {
        const handles = [...cache.values()];
        cache.clear();
        await Promise.all(handles.map((handle) => handle.dispose()));
      }),
  };
};

export class NativeDatabasePools extends Context.Service<
  NativeDatabasePools,
  NativeDatabasePoolRegistry
>()("@tx-agent-kit/worker/data/NativeDatabasePools") {}

/** Scoped Effect Layer holding process-lifetime Postgres pools, closed cleanly on Scope release. */
export const makeNativeDatabasePoolsLayer = (
  open: OpenBindings = openDatabaseBindings,
) =>
  Layer.effect(
    NativeDatabasePools,
    Effect.acquireRelease(
      Effect.sync(() => createNativeDatabasePoolRegistry(open)),
      (registry) => registry.closeAll(),
    ),
  );

export const NativeDatabasePoolsLive = makeNativeDatabasePoolsLayer();

const processPools = createNativeDatabasePoolRegistry();

export const closeNativeDatabasePools = (): Promise<void> =>
  Effect.runPromise(processPools.closeAll());

const DATABASE_ENV_ALIAS: Readonly<Record<string, string>> = {
  CONTROL_DB: "CONTROL_DATABASE_URL",
  SHARD_0: "SHARD_0_DATABASE_URL",
  SHARD_1: "SHARD_1_DATABASE_URL",
};

export function directUrl(
  binding: string,
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const alias = DATABASE_ENV_ALIAS[binding];
  const value =
    envSource[`POSTGRES_${binding}_URL`]?.trim() ||
    (alias ? envSource[alias]?.trim() : undefined);
  if (!value || !/^postgres(?:ql)?:\/\//.test(value)) {
    throw new Error(
      `Inject direct Postgres URL via POSTGRES_${binding}_URL (or legacy ${alias ?? `${binding}_DATABASE_URL`}). Single DATABASE_URL fallback is not supported.`,
    );
  }
  return value;
}

export function resolveNativeDatabaseUrls(
  config?: Pick<NativeConfig, "postgresUrls">,
): NativeDatabaseUrls {
  return {
    CONTROL_DB: config?.postgresUrls?.CONTROL_DB ?? directUrl("CONTROL_DB"),
    SHARD_0: config?.postgresUrls?.SHARD_0 ?? directUrl("SHARD_0"),
    SHARD_1: config?.postgresUrls?.SHARD_1 ?? directUrl("SHARD_1"),
  };
}

/** Ask the API to act on a native message; it answers with a status, never a record. */
export async function nativeApi(
  config: Pick<NativeConfig, "apiUrl" | "worktreeId">,
  action: string,
  message: NativeMessage,
  extra: JsonObject = {},
): Promise<void> {
  if (config.worktreeId) {
    await assertLocalEndpoint(config.apiUrl, config.worktreeId);
  }
  const secret = process.env.NATIVE_BRIDGE_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Inject a NATIVE_BRIDGE_SECRET of at least 32 characters");
  }
  const response = await fetch(
    new URL(`/api/internal/native/${action}`, config.apiUrl),
    {
      method: "POST",
      headers: {
        ...nativeTraceHeaders(),
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...message, ...extra }),
      signal: AbortSignal.timeout(20000),
    },
  );
  if (!response.ok) {
    throw new Error(`Native API ${action} failed (${response.status})`);
  }
  await response.body?.cancel();
}

/**
 * Reuse process-scoped Postgres pools keyed by connection URL/schema instead of
 * opening and closing new pg.Pools on every activity or metered action call.
 * Call closeNativeDatabasePools() during process shutdown.
 */
export async function withNativeDatabase<A>(
  action: (env: DatabaseEnv) => Promise<A>,
  config?: Pick<NativeConfig, "postgresUrls">,
  pools: NativeDatabasePoolRegistry = processPools,
): Promise<A> {
  const env = pools.get(resolveNativeDatabaseUrls(config));
  return action(env);
}

export const loadDispatch = (
  config: NativeConfig,
  message: NativeMessage,
  pools: NativeDatabasePoolRegistry = processPools,
): Promise<NativeDispatch> =>
  withNativeDatabase(
    (env) =>
      run(
        observe(
          loadNativeDispatch(env, message),
          "native.load",
          process.env,
          traceCarrier(new Headers(nativeTraceHeaders())),
        ),
      ),
    config,
    pools,
  );

export async function completeJob(
  config: NativeConfig,
  message: NativeMessage,
  status: "succeeded" | "failed",
  result: JsonObject,
) {
  const job = await withNativeDatabase(async (env) => {
    const dispatch = await run(
      observe(
        loadNativeDispatch(env, message),
        "native.load",
        process.env,
        traceCarrier(new Headers(nativeTraceHeaders())),
      ),
    );
    if (dispatch.event.type !== "native.requested") {
      throw new Error("Invalid completion reference");
    }
    return run(
      nativeJob(env, message.tenantId, (s) =>
        s.complete(dispatch.job.id, status, result),
      ).pipe((program) =>
        observe(
          program,
          "native.complete",
          process.env,
          traceCarrier(new Headers(nativeTraceHeaders())),
        ),
      ),
    );
  }, config);
  // The durable native.completed event lets the bridge/worker settle idempotently after a crash.
  try {
    await nativeApi(config, "wake", {
      ...message,
      eventId: nativeEventId("completed", message.tenantId, job.id),
    });
  } catch {
    /* background worker or retry loop owns durable settlement recovery */
  }
  return job;
}

export const meterJob = (
  config: NativeConfig,
  message: NativeMessage,
  command: typeof NativeMeterCommand.Type,
): Promise<NativeMeterResult> =>
  withNativeDatabase(
    (env) =>
      run(
        observe(
          executeNativeMeter(env, message, command),
          "native.meter",
          process.env,
          traceCarrier(new Headers(nativeTraceHeaders())),
        ),
      ),
    config,
  );
