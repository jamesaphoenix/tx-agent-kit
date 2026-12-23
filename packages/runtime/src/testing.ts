// Test-only: an environment on the databases that scripts/test-postgres.ts made for this run.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { inject } from "vitest";
import { openNodeAppEnv } from "./env";
import { DatabaseBinding, type DatabaseUrls } from "./providers/postgres/driver";

declare module "vitest" {
  interface ProvidedContext {
    /** Missing in the projects whose tests need no database. */
    readonly databases?: DatabaseUrls;
  }
}

/** Nothing listens here, so a unit test that queries a database fails at once. */
const OFFLINE_URL = "postgres://offline@127.0.0.1:1/offline";

const urls = inject("databases") ?? {
  CONTROL_DB: OFFLINE_URL,
  SHARD_0: OFFLINE_URL,
  SHARD_1: OFFLINE_URL,
};

const opened = openNodeAppEnv({ urls });

/** Never holds a setting of the shell the tests run in, so no test can use somebody's real keys. */
export const env = opened.env;

export const closeTestDatabases = opened.dispose;

/** The settings with which a process uses the databases of the running tests. */
export const databaseVariables = {
  POSTGRES_CONTROL_DB_URL: urls.CONTROL_DB,
  POSTGRES_SHARD_0_URL: urls.SHARD_0,
  POSTGRES_SHARD_1_URL: urls.SHARD_1,
};

/** Runs a file the way the Docker image does, as a process that sees no variables but these. */
export const startProcess = (
  file: URL,
  variables: Readonly<Record<string, string>>,
) => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(file)],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...variables, PATH: process.env.PATH, HOME: process.env.HOME },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
  const exitCode = new Promise<number | null>((resolve) => {
    child.once("close", resolve);
  });
  return {
    exitCode,
    output: () => output,
    stop: (signal: "SIGINT" | "SIGTERM" = "SIGTERM") => {
      child.kill(signal);
      return exitCode;
    },
  };
};

/** A binding for tests that must not reach Postgres. */
export const offlineDatabase = (): DatabaseBinding =>
  new DatabaseBinding(new Pool({ connectionString: OFFLINE_URL }));
