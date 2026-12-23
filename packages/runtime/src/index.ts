import {
  connect,
  type DatabaseBinding,
  type DatabaseClient,
} from "./providers/postgres/driver";
import { Context, Effect, Layer, Result } from "effect";
import { printing } from "./logger";

export {
  DatabaseBinding,
  connect,
  authDatabaseProvider,
  shardBindings,
  sqlLeastFunction,
  sqlGreatestFunction,
} from "./providers/postgres/driver";
export type {
  DatabaseClient,
  DatabaseEnv,
  DatabaseUrls,
} from "./providers/postgres/driver";

export {
  DomainError,
  failure,
  failureResponse,
  unavailableResponse,
  fromCause,
  required,
} from "./errors";
export { attempt } from "./attempt";
export { errorText, redactTelemetry, safeCause, safeError } from "./safe-errors";
export { printing, printLog } from "./logger";
export { recordColumns, runListQuery, runListQueryFrom } from "./lists";

export class ControlDatabase extends Context.Service<
  ControlDatabase,
  { readonly client: DatabaseClient }
>()("@tx-agent-kit/runtime/index/ControlDatabase") {}

export const controlDbLayer = (binding: DatabaseBinding) =>
  Layer.succeed(ControlDatabase, { client: connect(binding) });

export class Database extends Context.Service<
  Database,
  {
    readonly control: DatabaseBinding;
    readonly tenant: DatabaseBinding;
    readonly tenantId: string;
    readonly controlClient: DatabaseClient;
    readonly tenantClient: DatabaseClient;
  }
>()("@tx-agent-kit/runtime/index/Database") {}

export const dbLayer = (
  control: DatabaseBinding,
  tenant: DatabaseBinding,
  tenantId: string,
) =>
  Layer.succeed(Database, {
    control,
    tenant,
    tenantId,
    controlClient: connect(control),
    tenantClient: connect(tenant),
  });

/** Run an Effect within an explicit scoped Layer boundary (invocation-local DB/tenant/request layers). */
export const provideScoped = <A, E, R, LE>(
  program: Effect.Effect<A, E, R>,
  layer: Layer.Layer<R, LE>,
): Effect.Effect<A, E | LE> =>
  Effect.scoped(
    Layer.build(layer).pipe(
      Effect.flatMap((services) => Effect.provide(program, services)),
    ),
  );

/** Promise boundary for vendor hooks, Worker entry points, CLI and test runners. */
export const run = async <A, E>(program: Effect.Effect<A, E>) => {
  const result = await Effect.runPromise(
    // For what it logs outside `observe`. Effect would print an error as it is.
    Effect.result(program).pipe(Effect.provide(printing(undefined))),
  );
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
};

export {
  createMemoryKv,
  createMemoryObjectStore,
  createInMemoryRateLimiter,
  openNodeAppEnv,
} from "./env";
export type { AppEnv } from "./env";

export {
  filledIn,
  localSettings,
  readDatabaseUrls,
  readSettings,
  readTemporalSettings,
} from "./settings";
export type { Settings, Variables } from "./settings";

export type Actor = {
  readonly userId: string;
  readonly headers: Headers;
  readonly keyTenantId?: string;
  readonly permissions?: string[];
  readonly credential?: "key" | "oauth";
};

export * from "./native";

export { canonicalJson } from "./json";
export type { JsonObject, JsonValue } from "./json";
export { isJsonObject, isReadonlyArray } from "@tx-agent-kit/query";
export { isLocalhostUrl } from "./url";

export {
  observe,
  writeLog,
  continueTrace,
  currentTrace,
  traceCarrier,
  resolveAllowedOtlpUrl,
  resolveOtlpHeaders,
  closeTelemetry,
} from "./telemetry";
export type { TelemetryConfig, TraceCarrier } from "./telemetry";

export { observedCallback } from "./telemetry-boundary";
export { reportTelemetryExport } from "./telemetry-diagnostics";

export { captureServerEvent, resolvePostHogHost } from "./product-analytics";

export { captureServerException } from "./sentry";
export type { SentryConfig } from "./sentry";

export { assertLocalEndpoint } from "./local-endpoint";
