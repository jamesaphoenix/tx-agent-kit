import {
  connect,
  type DatabaseBinding,
  type DatabaseClient,
} from "./providers/postgres/driver";
import { Context, Effect, Layer, Result, type Schema } from "effect";
import { fromCause } from "./errors";

export {
  DatabaseBinding,
  connect,
  normalizeDatabaseUrlKey,
  openDatabaseBindings,
  authDatabaseProvider,
  parseNumeric,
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
  AppHttpErrors,
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  DatabaseError,
  DomainError,
  DomainErrorCode,
  ExternalServiceError,
  InsufficientCreditsError,
  NotFoundError,
  RateLimitError,
  UnavailableError,
  ValidationError,
  failure,
  fromCause,
  required,
  toHttpError,
} from "./errors";
export type { AppError } from "./errors";

/** Wrap an asynchronous vendor API exactly where it enters the Effect program. */
export const attempt = <A>(operation: () => A | PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(operation()),
    catch: fromCause,
  }).pipe(Effect.withSpan("infrastructure.call"));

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

export const databaseContext = (
  control: DatabaseBinding,
  tenant: DatabaseBinding,
  tenantId: string,
) =>
  Database.of({
    control,
    tenant,
    tenantId,
    controlClient: connect(control),
    tenantClient: connect(tenant),
  });

export const dbLayer = (
  control: DatabaseBinding,
  tenant: DatabaseBinding,
  tenantId: string,
) => Layer.succeed(Database, databaseContext(control, tenant, tenantId));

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
  const result = await Effect.runPromise(Effect.result(program));
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
};

export {
  createMemoryKv,
  createMemoryObjectStore,
  createInMemoryRateLimiter,
  openNodeAppEnv,
} from "./env";
export type {
  AppEnv,
  EdgeEnv,
  KeyValueStore,
  ObjectStore,
  ObjectStoreItem,
  OpenNodeAppEnvOptions,
  OpenedNodeAppEnv,
  RateLimiter,
} from "./env";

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

export type JsonValue = Schema.Json;
export type JsonObject = Schema.JsonObject;

export { canonicalJson, stripJsonc } from "./json";
export { isJsonObject, isReadonlyArray } from "@tx-agent-kit/query";
export { isLocalhostUrl } from "./url";
export type { LocalhostUrlOptions } from "./url";

export {
  observe,
  continueTrace,
  currentTrace,
  traceCarrier,
  redactTelemetry,
  resolveAllowedOtlpUrl,
  resolveOtlpHeaders,
  closeTelemetry,
} from "./telemetry";
export type { TelemetryConfig, TraceCarrier } from "./telemetry";

export { observedCallback } from "./telemetry-boundary";
export { reportTelemetryExport } from "./telemetry-diagnostics";

export {
  DEFAULT_POSTHOG_HOST,
  captureServerEvent,
  resolvePostHogHost,
} from "./product-analytics";
export type {
  AnalyticsFetch,
  ProductAnalyticsConfig,
  ServerAnalyticsEvent,
  ServerAnalyticsPropertyValue,
} from "./product-analytics";

export {
  DEFAULT_SPOTLIGHT_URL,
  captureServerException,
  parseSentryDsn,
} from "./sentry";
export type {
  ParsedSentryDsn,
  SentryConfig,
  SentryFetch,
  ServerErrorCaptureInput,
} from "./sentry";

export { assertLocalEndpoint } from "./local-endpoint";
