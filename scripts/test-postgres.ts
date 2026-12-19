import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { migratePostgres } from "./postgres-migrations";

const exec = promisify(execFile);

const POSTGRES_BINDINGS = ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const;
const SAFE_TEST_SCHEMA_RE = /^test_[a-z0-9_]{1,58}$/;
const PG_MAX_IDENTIFIER_LENGTH = 63;

export interface ProvisionedTestDatabases {
  readonly urls: {
    readonly CONTROL_DB: string;
    readonly SHARD_0: string;
    readonly SHARD_1: string;
  };
  readonly dispose: () => Promise<void>;
}

function quotePgIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function makeIsolatedSchemaName(prefix: string): string {
  const randomSuffix = randomUUID().replace(/-/g, "").slice(0, 12);
  const rawPrefix = prefix
    .toLowerCase()
    .replace(/^test_+/i, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const maxPrefixLength = PG_MAX_IDENTIFIER_LENGTH - 5 - 1 - randomSuffix.length;
  const trimmedPrefix = rawPrefix.slice(0, maxPrefixLength).replace(/_+$/g, "");
  return trimmedPrefix.length > 0
    ? `test_${trimmedPrefix}_${randomSuffix}`
    : `test_${randomSuffix}`;
}

function withSchemaSearchPath(baseUrl: string, schemaName: string): string {
  const url = new URL(baseUrl);
  const existingOptions = url.searchParams.get("options") ?? "";
  const remaining = existingOptions
    .replace(/-c\s+search_path=(?:"[^"]*"|\S+)/g, "")
    .replace(/--search_path=(?:"[^"]*"|\S+)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const searchPathFlag = `-c search_path=${quotePgIdentifier(schemaName)}`;
  const combined =
    remaining.length > 0 ? `${remaining} ${searchPathFlag}` : searchPathFlag;
  url.searchParams.set("options", combined);
  return url.toString();
}

async function runAdminQuery(adminUrl: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function createIsolatedSchema(
  adminUrl: string,
  prefix: string,
): Promise<{
  readonly schemaName: string;
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
}> {
  const schemaName = makeIsolatedSchemaName(prefix);
  await runAdminQuery(
    adminUrl,
    `CREATE SCHEMA IF NOT EXISTS ${quotePgIdentifier(schemaName)}`,
  );
  let dropped = false;
  return {
    schemaName,
    databaseUrl: withSchemaSearchPath(adminUrl, schemaName),
    drop: async () => {
      if (dropped) return;
      dropped = true;
      if (!SAFE_TEST_SCHEMA_RE.test(schemaName)) {
        throw new Error(`Refusing to drop non-test schema "${schemaName}"`);
      }
      await runAdminQuery(
        adminUrl,
        `DROP SCHEMA IF EXISTS ${quotePgIdentifier(schemaName)} CASCADE`,
      );
    },
  };
}

/** An invocation-owned container, never a developer database or existing service. */
export async function testPostgres() {
  const name = `tx-agent-kit-test-${randomUUID()}`;
  const stopSync = () => {
    try {
      execFileSync("docker", ["rm", "-f", name], {
        stdio: "ignore",
        timeout: 20000,
      });
    } catch {
      /* Already disposed. */
    }
  };
  const cleanupListeners = () => {
    process.removeListener("exit", stopSync);
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  };
  const onSignal = (signal: NodeJS.Signals) => {
    cleanupListeners();
    stopSync();
    if (process.listenerCount(signal) === 0) {
      process.kill(process.pid, signal);
    }
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  const dispose = async () => {
    cleanupListeners();
    try {
      await exec("docker", ["rm", "-f", name]);
    } catch {
      /* Already disposed. */
    }
  };
  await exec("docker", [
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:17-alpine",
  ]);
  process.once("exit", stopSync);
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  try {
    const port = (await exec("docker", ["port", name, "5432/tcp"])).stdout
      .trim()
      .split(":")
      .at(-1);
    const base = `postgres://postgres:test-only@127.0.0.1:${port}`;
    const pool = new Pool({ connectionString: `${base}/postgres`, max: 1 });
    pool.on("error", () => {});
    try {
      const deadline = Date.now() + 30000;
      while (true) {
        try {
          await pool.query("SELECT 1");
          break;
        } catch (error) {
          if (Date.now() > deadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      for (const binding of POSTGRES_BINDINGS) {
        await pool.query(`CREATE DATABASE ${binding.toLowerCase()}`);
      }
    } finally {
      await pool.end();
    }
    const urls = {
      CONTROL_DB: `${base}/control_db`,
      SHARD_0: `${base}/shard_0`,
      SHARD_1: `${base}/shard_1`,
    };
    for (const binding of POSTGRES_BINDINGS) {
      const url = urls[binding];
      process.env[`POSTGRES_${binding}_URL`] = url;
      await migratePostgres(
        url,
        binding === "CONTROL_DB" ? "control" : "tenant",
      );
    }
    return { urls, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * Provision isolated Postgres control/shard0/shard1 schemas on an existing Postgres admin URL
 * when provided, or spin up an ephemeral Docker Postgres container when none is configured.
 */
export async function provisionIsolatedTestDatabases(): Promise<ProvisionedTestDatabases> {
  const adminUrl =
    process.env.TEST_POSTGRES_ADMIN_URL ??
    process.env.TEST_POSTGRES_URL ??
    process.env.DATABASE_URL;

  if (adminUrl && /^postgres(?:ql)?:\/\//.test(adminUrl)) {
    const created: Array<{ readonly drop: () => Promise<void> }> = [];
    try {
      const control = await createIsolatedSchema(adminUrl, "control");
      created.push(control);
      const shard0 = await createIsolatedSchema(adminUrl, "shard0");
      created.push(shard0);
      const shard1 = await createIsolatedSchema(adminUrl, "shard1");
      created.push(shard1);

      await migratePostgres(control.databaseUrl, "control");
      await migratePostgres(shard0.databaseUrl, "tenant");
      await migratePostgres(shard1.databaseUrl, "tenant");

      return {
        urls: {
          CONTROL_DB: control.databaseUrl,
          SHARD_0: shard0.databaseUrl,
          SHARD_1: shard1.databaseUrl,
        },
        dispose: async () => {
          await Promise.allSettled(created.map((schema) => schema.drop()));
        },
      };
    } catch (error) {
      await Promise.allSettled(created.map((schema) => schema.drop()));
      throw error;
    }
  }

  const started = await testPostgres();
  return {
    urls: {
      CONTROL_DB: started.urls.CONTROL_DB,
      SHARD_0: started.urls.SHARD_0,
      SHARD_1: started.urls.SHARD_1,
    },
    dispose: started.dispose,
  };
}
