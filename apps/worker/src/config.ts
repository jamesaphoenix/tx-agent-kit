import type { NativeConnectionOptions } from "@temporalio/worker";
import { project } from "@tx-agent-kit/config";
import {
  filledIn,
  type NativeTarget,
  type Settings,
  type Variables,
} from "@tx-agent-kit/runtime";
import { Schema } from "effect";

const shared = {
  TEMPORAL_ADDRESS: Schema.String,
  TEMPORAL_NAMESPACE: Schema.String,
  TEMPORAL_QUEUE_PREFIX: Schema.String,
  TEMPORAL_TLS: Schema.Literals(["true", "false"]),
  /** The PEM root certificate of a server that has a private one. */
  TEMPORAL_SERVER_CA: Schema.optionalKey(Schema.String),
};

const decode = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ ...shared, TEMPORAL_AUTH: Schema.Literal("none") }),
    Schema.Struct({
      ...shared,
      TEMPORAL_AUTH: Schema.Literal("api-key"),
      TEMPORAL_API_KEY: Schema.String,
    }),
    Schema.Struct({
      ...shared,
      TEMPORAL_AUTH: Schema.Literal("mtls"),
      TEMPORAL_CLIENT_CERT: Schema.String,
      TEMPORAL_CLIENT_KEY: Schema.String,
    }),
  ]),
  { errors: "all" },
);

export interface TemporalConfig {
  readonly namespace: string;
  /** Starts the name of every queue and workflow, so environments can share a namespace. */
  readonly prefix: string;
  readonly connection: Pick<NativeConnectionOptions, "address" | "tls" | "apiKey">;
}

/** Reads how to reach Temporal. Only a local process may leave out where it is. */
export const readTemporalConfig = (
  { ENVIRONMENT, WORKTREE_ID }: Settings,
  variables: Variables = process.env,
): TemporalConfig => {
  const isLocal = ENVIRONMENT === "local";
  // Worktrees share one local Temporal, and must not take each other's jobs.
  const owner = WORKTREE_ID ?? ENVIRONMENT;
  const temporal = decode({
    TEMPORAL_QUEUE_PREFIX: `${project.slug}-${owner}`,
    TEMPORAL_TLS: isLocal ? "false" : "true",
    TEMPORAL_AUTH: "none",
    ...(isLocal
      ? { TEMPORAL_ADDRESS: "127.0.0.1:7233", TEMPORAL_NAMESPACE: "default" }
      : {}),
    ...filledIn(variables),
  });
  const tls = {
    ...(temporal.TEMPORAL_SERVER_CA
      ? { serverRootCACertificate: Buffer.from(temporal.TEMPORAL_SERVER_CA) }
      : {}),
    ...(temporal.TEMPORAL_AUTH === "mtls"
      ? {
          clientCertPair: {
            crt: Buffer.from(temporal.TEMPORAL_CLIENT_CERT),
            key: Buffer.from(temporal.TEMPORAL_CLIENT_KEY),
          },
        }
      : {}),
  };
  return {
    namespace: temporal.TEMPORAL_NAMESPACE,
    prefix: temporal.TEMPORAL_QUEUE_PREFIX,
    connection: {
      address: temporal.TEMPORAL_ADDRESS,
      tls: temporal.TEMPORAL_TLS === "true" && tls,
      ...(temporal.TEMPORAL_AUTH === "api-key"
        ? { apiKey: temporal.TEMPORAL_API_KEY }
        : {}),
    },
  };
};

export const taskQueue = (
  { prefix }: Pick<TemporalConfig, "prefix">,
  target: NativeTarget,
) => `${prefix}-${target}`;

export const temporalWorkflowId = (
  { prefix }: Pick<TemporalConfig, "prefix">,
  tenantId: string,
  jobId: string,
) =>
  `${prefix}:native:${encodeURIComponent(tenantId)}:${encodeURIComponent(jobId)}`;
