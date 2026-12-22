import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NativeConfig } from "./config";

export interface OwnedExecution {
  readonly workflowId: string;
  readonly prefix: string;
  readonly target: "rendering" | "agent-runtime";
  readonly address: string;
  readonly namespace: string;
}

export async function atomicJson(path: string, value: object): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temp, path);
}

/** The settings that decide who owns a Temporal execution. */
export type ExecutionOwner = Pick<
  NativeConfig,
  "environment" | "worktreeRoot" | "prefix" | "address" | "namespace"
>;

/** Record before starting: cleanup must not depend on eventually consistent Temporal visibility. */
export async function recordWorktreeExecution(
  config: ExecutionOwner,
  workflowId: string,
  target: OwnedExecution["target"],
): Promise<void> {
  if (config.environment !== "local" || !config.worktreeRoot) return;
  if (!workflowId.startsWith(config.prefix + ":")) {
    throw new Error("Refusing an unscoped local Temporal execution");
  }
  const directory = join(config.worktreeRoot, "state/temporal-executions");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await atomicJson(
    join(
      directory,
      createHash("sha256").update(workflowId).digest("hex") + ".json",
    ),
    {
      workflowId,
      prefix: config.prefix,
      target,
      address: config.address,
      namespace: config.namespace,
    },
  );
  await atomicJson(join(config.worktreeRoot, "state/temporal-used.json"), {
    prefix: config.prefix,
    address: config.address,
    namespace: config.namespace,
  });
}
