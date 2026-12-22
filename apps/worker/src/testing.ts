// Test-only: runs the worker the way production does, as a process of its own.
import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const url = ({ pool }: DatabaseBinding) => pool.options.connectionString ?? "";

/** The databases of the running tests. */
export const databaseVariables = {
  POSTGRES_CONTROL_DB_URL: url(env.CONTROL_DB),
  POSTGRES_SHARD_0_URL: url(env.SHARD_0),
  POSTGRES_SHARD_1_URL: url(env.SHARD_1),
};

/** Starts a worker that sees no variables but these. */
export const startWorker = (variables: Readonly<Record<string, string>>) => {
  const worker = spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./index.ts", import.meta.url))],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...variables, PATH: process.env.PATH, HOME: process.env.HOME },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  for (const stream of [worker.stdout, worker.stderr])
    stream.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
  const exitCode = new Promise<number | null>((resolve) => {
    worker.once("close", resolve);
  });
  return {
    exitCode,
    output: () => output,
    stop: (signal: "SIGINT" | "SIGTERM" | "SIGKILL" = "SIGTERM") => {
      worker.kill(signal);
      return exitCode;
    },
  };
};
