import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { migratePostgres } from "./postgres-migrations";

const docker = async (command: string) =>
  (await promisify(execFile)("docker", command.split(" "))).stdout.trim();

const query = async (url: string, statements: ReadonlyArray<string>) => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
};

/** A Postgres server of our own, in a container that never outlives this process. */
const startServer = async () => {
  const name = `tx-agent-kit-test-${randomUUID()}`;
  const stop = () => {
    process.removeListener("exit", stop);
    spawnSync("docker", ["rm", "--force", "--volumes", name], { timeout: 20_000 });
  };
  process.once("exit", stop);
  await docker(
    `run --detach --rm --name ${name} --publish 127.0.0.1::5432 --env POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine`,
  );
  const port = (await docker(`port ${name} 5432/tcp`)).split(":").at(-1);
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      await query(url, ["SELECT 1"]);
      return { url, stop };
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(100);
    }
  }
};

/** New, migrated databases on the server in TEST_POSTGRES_ADMIN_URL, or else on one of our own. */
export const createDatabases = async () => {
  const adminUrl = process.env.TEST_POSTGRES_ADMIN_URL;
  const server = adminUrl ? { url: adminUrl, stop: () => {} } : await startServer();
  const run = `test_${randomUUID().slice(0, 8)}`;
  const names = { CONTROL_DB: `${run}_control`, SHARD_0: `${run}_shard_0`, SHARD_1: `${run}_shard_1` };
  const each = (statement: (name: string) => string) =>
    query(server.url, Object.values(names).map(statement));
  const addressOf = (name: string) => Object.assign(new URL(server.url), { pathname: name }).href;
  const urls = {
    CONTROL_DB: addressOf(names.CONTROL_DB),
    SHARD_0: addressOf(names.SHARD_0),
    SHARD_1: addressOf(names.SHARD_1),
  };
  const dispose = async () => {
    await each((name) => `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    server.stop();
  };
  try {
    await each((name) => `CREATE DATABASE ${name}`);
    await migratePostgres(urls.CONTROL_DB, "control");
    await migratePostgres(urls.SHARD_0, "tenant");
    await migratePostgres(urls.SHARD_1, "tenant");
    return { urls, dispose };
  } catch (error) {
    await dispose().catch((problem: Error) =>
      console.warn("The test databases were not removed", problem),
    );
    throw error;
  }
};

/** Vitest calls this before the first test that needs a database, and its result after the last. */
export async function setup(project: TestProject) {
  const { urls, dispose } = await createDatabases();
  project.provide("databases", urls);
  return dispose;
}
