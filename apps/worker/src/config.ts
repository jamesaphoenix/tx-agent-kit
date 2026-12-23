import type { NativeConnectionOptions } from "@temporalio/worker";
import { project } from "@tx-agent-kit/config";
import {
  readTemporalSettings,
  type NativeTarget,
  type Settings,
  type Variables,
} from "@tx-agent-kit/runtime";

export interface TemporalConfig {
  readonly namespace: string;
  /** Starts the name of every queue and workflow, so environments can share a namespace. */
  readonly prefix: string;
  readonly connection: Pick<NativeConnectionOptions, "address" | "tls" | "apiKey">;
}

export const readTemporalConfig = (
  { ENVIRONMENT, WORKTREE_ID }: Settings,
  variables: Variables = process.env,
): TemporalConfig => {
  const temporal = readTemporalSettings(ENVIRONMENT, variables);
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
    // Worktrees share one local Temporal, and must not take each other's jobs.
    prefix:
      temporal.TEMPORAL_QUEUE_PREFIX ??
      `${project.slug}-${WORKTREE_ID ?? ENVIRONMENT}`,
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
