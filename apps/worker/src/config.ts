export type WorkerEnvironment = "local" | "staging" | "prod";

export interface NativeConnectionConfig {
  readonly address: string;
  readonly tls?: {
    readonly serverRootCACertificate?: Buffer;
    readonly clientCertPair?: {
      readonly crt: Buffer;
      readonly key: Buffer;
    };
  };
  readonly apiKey?: string;
}

export interface NativeConfig {
  readonly environment: WorkerEnvironment;
  readonly project: string;
  readonly prefix: string;
  readonly queuePrefix: string;
  readonly database: "postgres";
  readonly address: string;
  readonly namespace: string;
  readonly tls: boolean;
  readonly auth: "none" | "api-key" | "mtls";
  readonly apiUrl: string;
  readonly dispatcherUrl: string;
  readonly dispatcherPort?: number;
  readonly recoverySeconds: number;
  readonly worktreeRoot?: string;
  readonly worktreeId?: string;
  readonly postgresUrls?: Readonly<
    Record<"CONTROL_DB" | "SHARD_0" | "SHARD_1", string>
  >;
  readonly connection: NativeConnectionConfig;
}

function resolveEnvironment(input?: string): WorkerEnvironment {
  if (input === "local" || input === "staging" || input === "prod") {
    return input;
  }
  throw new Error("Set NATIVE_ENVIRONMENT=local|staging|prod");
}

export function resolveOptionalPostgresUrls(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<"CONTROL_DB" | "SHARD_0" | "SHARD_1", string>> | undefined {
  const control =
    envSource.POSTGRES_CONTROL_DB_URL?.trim() ||
    envSource.CONTROL_DATABASE_URL?.trim();
  const shard0 =
    envSource.POSTGRES_SHARD_0_URL?.trim() ||
    envSource.SHARD_0_DATABASE_URL?.trim();
  const shard1 =
    envSource.POSTGRES_SHARD_1_URL?.trim() ||
    envSource.SHARD_1_DATABASE_URL?.trim();
  if (!control || !shard0 || !shard1) return undefined;
  return {
    CONTROL_DB: control,
    SHARD_0: shard0,
    SHARD_1: shard1,
  };
}

/**
 * Resolve Temporal + Postgres worker configuration directly from environment variables.
 * Pure Node.js configuration with zero workspace-escaping script dependencies.
 */
export async function nativeConfiguration(
  _root = process.cwd(),
  environmentInput: string = process.env.NATIVE_ENVIRONMENT ??
    process.env.ENVIRONMENT ??
    "local",
  cleanup = false,
): Promise<NativeConfig> {
  const environment = resolveEnvironment(environmentInput);
  if (process.env.TEMPORAL_ENABLED !== "true" && !cleanup) {
    throw new Error(
      "Temporal is disabled. Set TEMPORAL_ENABLED=true to start Temporal workers.",
    );
  }

  const address = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
  const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
  const project = process.env.PROJECT_SLUG ?? "tx-agent-kit";
  const queuePrefix =
    process.env.TEMPORAL_QUEUE_PREFIX ?? `${project}-${environment}`;
  const tlsEnabled =
    process.env.TEMPORAL_TLS === "true" ||
    (process.env.TEMPORAL_TLS !== "false" && environment !== "local");
  const authMode =
    process.env.TEMPORAL_AUTH === "api-key" ||
    process.env.TEMPORAL_AUTH === "mtls"
      ? process.env.TEMPORAL_AUTH
      : "none";

  const apiKey =
    authMode === "api-key" ? process.env.TEMPORAL_API_KEY : undefined;
  if (authMode === "api-key" && !apiKey) {
    throw new Error("Inject TEMPORAL_API_KEY from 1Password");
  }
  const certificate =
    authMode === "mtls" ? process.env.TEMPORAL_CLIENT_CERT : undefined;
  const key = authMode === "mtls" ? process.env.TEMPORAL_CLIENT_KEY : undefined;
  if (authMode === "mtls" && (!certificate || !key)) {
    throw new Error(
      "Inject TEMPORAL_CLIENT_CERT and TEMPORAL_CLIENT_KEY from 1Password",
    );
  }
  const rootCA = process.env.TEMPORAL_SERVER_CA;
  const tls = tlsEnabled
    ? {
        ...(rootCA ? { serverRootCACertificate: Buffer.from(rootCA) } : {}),
        ...(certificate && key
          ? {
              clientCertPair: {
                crt: Buffer.from(certificate),
                key: Buffer.from(key),
              },
            }
          : {}),
      }
    : undefined;

  const apiUrl =
    process.env.API_URL ?? process.env.APP_URL ?? "http://127.0.0.1:4000";
  const dispatcherPort = Number(process.env.NATIVE_DISPATCH_PORT ?? 4311);
  const dispatcherUrl =
    process.env.NATIVE_DISPATCHER_URL ?? `http://127.0.0.1:${dispatcherPort}`;
  const recoverySeconds = Number(process.env.OUTBOX_RECOVERY_SECONDS ?? 60);
  const postgresUrls = cleanup ? undefined : resolveOptionalPostgresUrls();
  const worktreeId = process.env.WORKTREE_ID;
  const worktreeRoot = process.env.WORKTREE_ROOT;

  return {
    environment,
    project,
    prefix: queuePrefix,
    queuePrefix,
    database: "postgres",
    address,
    namespace,
    tls: tlsEnabled,
    auth: authMode,
    apiUrl,
    dispatcherUrl,
    dispatcherPort,
    recoverySeconds: Number.isFinite(recoverySeconds) && recoverySeconds > 0 ? recoverySeconds : 60,
    ...(worktreeRoot ? { worktreeRoot } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    ...(postgresUrls ? { postgresUrls } : {}),
    connection: {
      address,
      ...(tls !== undefined ? { tls } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
    },
  };
}

export const taskQueue = (
  config: Pick<NativeConfig, "prefix">,
  target: "rendering" | "agent-runtime",
) => `${config.prefix}-${target}`;

export const temporalWorkflowId = (
  config: Pick<NativeConfig, "prefix">,
  tenantId: string,
  jobId: string,
) =>
  `${config.prefix}:native:${encodeURIComponent(tenantId)}:${encodeURIComponent(jobId)}`;
