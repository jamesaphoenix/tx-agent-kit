import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, createHmac } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";
import { Predicate, Schema } from "effect";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import {
  ensureWorktreeContext,
  readWorktreeContext,
  withSharedLock,
  atomicJson,
} from "./context";
const exec = promisify(execFile);
const bindings = ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const;
const WorktreePostgresSchema = Schema.Struct({
  version: Schema.Literal(2),
  container: Schema.String,
  root: Schema.String,
  schema: Schema.String,
  role: Schema.String,
  urls: Schema.Record(Schema.String, Schema.String),
});
export type WorktreePostgres = typeof WorktreePostgresSchema.Type;
const isSharedSchemaDescriptor = Schema.is(Schema.Struct({ version: Schema.Literal(2) }));
const decodeWorktreePostgres = Schema.decodeUnknownSync(WorktreePostgresSchema);
interface SharedPostgres {
  container: string;
  root: string;
  project: string;
  base: string;
}
const decodeSharedPostgres = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      container: Schema.String,
      root: Schema.String,
      project: Schema.String,
      base: Schema.String,
    }),
  ),
);
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));
const decodeContainerEnv = Schema.decodeSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
export async function readWorktreePostgres(
  root: string,
): Promise<WorktreePostgres | undefined> {
  let text: string;
  try {
    text = await readFile(join(root, "state/worktree-postgres.json"), "utf8");
  } catch (error) {
    if (causeCode(error) === "ENOENT") return;
    throw error;
  }
  const json = decodeJson(text);
  if (!isSharedSchemaDescriptor(json))
    throw new Error(
      "Legacy Postgres data retained. Explicitly reset this worktree's local database before shared-schema setup; see docs/WORKTREES.md",
    );
  const value = decodeWorktreePostgres(json);
  const context = await readWorktreeContext(root);
  if (
    !context ||
    value.root !== context.root ||
    value.schema !== context.schema ||
    value.role !== context.schema ||
    value.container !== `tx-agent-kit-shared-${context.project}` ||
    bindings.some((binding) => {
      const url = new URL(value.urls[binding]);
      return (
        url.username !== context.schema ||
        !/^[a-f0-9]{64}$/.test(url.password) ||
        url.search !== "" ||
        url.hash !== "" ||
        url.pathname !== `/${binding.toLowerCase()}` ||
        !["127.0.0.1", "localhost"].includes(url.hostname)
      );
    })
  )
    throw new Error("Invalid worktree database ownership");
  return value;
}
async function containerOwner(container: string): Promise<string | undefined> {
  try {
    return (
      await exec("docker", [
        "inspect",
        "--format",
        '{{index .Config.Labels "tx-agent-kit.shared"}}',
        container,
      ])
    ).stdout.trim();
  } catch (error) {
    if (
      /No such (object|container)/i.test(
        Predicate.hasProperty(error, "stderr") && typeof error.stderr === "string"
          ? error.stderr
          : "",
      )
    )
      return undefined;
    throw error;
  }
}
async function verifyShared(
  server: SharedPostgres,
  identity: { primary: string; project: string },
  allowMissing = false,
) {
  const origin = new URL(server.base);
  if (
    server.project !== identity.project ||
    server.root !== identity.primary ||
    server.container !== `tx-agent-kit-shared-${identity.project}` ||
    !["postgres:", "postgresql:"].includes(origin.protocol) ||
    origin.hostname !== "127.0.0.1" ||
    origin.username !== "postgres" ||
    !/^[a-f0-9]{64}$/.test(origin.password) ||
    !["", "/"].includes(origin.pathname) ||
    origin.search ||
    origin.hash
  )
    throw new Error("Invalid shared Postgres origin ownership");
  const owner = await containerOwner(server.container);
  if (owner === undefined && allowMissing) return false;
  if (owner !== `${server.project}:${server.root}`)
    throw new Error("Shared Postgres ownership mismatch");
  return true;
}

async function ensureShared(root: string) {
  return withSharedLock(root, "postgres", async (identity) => {
    const path = join(identity.shared, "postgres.json");
    let server: SharedPostgres;
    let created = false;
    try {
      server = decodeSharedPostgres(await readFile(path, "utf8"));
    } catch (error) {
      if (causeCode(error) !== "ENOENT") throw error;
      const container = `tx-agent-kit-shared-${identity.project}`;
      const owner = await containerOwner(container);
      let password: string;
      if (owner !== undefined) {
        if (owner !== `${identity.project}:${identity.primary}`)
          throw new Error(
            "Refusing to read credentials from an unrelated container",
          );
        const environment = decodeContainerEnv(
          (
            await exec("docker", [
              "inspect",
              "--format",
              "{{json .Config.Env}}",
              container,
            ])
          ).stdout,
        );
        password =
          environment
            .find((value) => value.startsWith("POSTGRES_PASSWORD="))
            ?.slice("POSTGRES_PASSWORD=".length) ?? "";
        if (!/^[a-f0-9]{64}$/.test(password))
          throw new Error(
            "Owned shared Postgres credentials are unavailable; restore its private descriptor",
          );
      } else password = Buffer.from(randomBytes(32)).toString("hex");
      server = {
        container,
        root: identity.primary,
        project: identity.project,
        base: `postgres://postgres:${password}@127.0.0.1:5432`,
      };
      // Persist credentials before launch. A crash at either side of Docker creation is resumable.
      await atomicJson(path, server);
    }
    if (
      server.project !== identity.project ||
      server.root !== identity.primary ||
      server.container !== `tx-agent-kit-shared-${identity.project}`
    )
      throw new Error("Invalid shared Postgres ownership");
    if (!(await verifyShared(server, identity, true))) {
      await exec(
        "docker",
        [
          "run",
          "--detach",
          "--name",
          server.container,
          "--label",
          `tx-agent-kit.shared=${identity.project}:${identity.primary}`,
          "--publish",
          "127.0.0.1::5432",
          "--env",
          "POSTGRES_PASSWORD",
          "postgres:17-alpine",
        ],
        {
          env: {
            ...process.env,
            POSTGRES_PASSWORD: new URL(server.base).password,
          },
        },
      );
      created = true;
      await verifyShared(server, identity);
    }
    await exec("docker", ["start", server.container]);
    const mapping = (
      await exec("docker", ["port", server.container, "5432/tcp"])
    ).stdout.trim();
    const port = mapping.slice(mapping.lastIndexOf(":") + 1);
    const url = new URL(server.base);
    url.port = port;
    server.base = url.toString().replace(/\/$/, "");
    await atomicJson(path, server);
    const pool = new Pool({
      connectionString: server.base + "/postgres",
      max: 1,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      lock_timeout: 3000,
    });
    pool.on("error", () => {});
    try {
      const deadline = Date.now() + 30000;
      while (true) {
        try {
          await pool.query("SELECT 1");
          break;
        } catch {
          if (Date.now() > deadline)
            throw new Error("Shared Postgres did not become ready");
          await new Promise((done) => setTimeout(done, 100));
        }
      }
      for (const binding of bindings) {
        const database = binding.toLowerCase();
        if (
          !(
            await pool.query("SELECT 1 FROM pg_database WHERE datname=$1", [
              database,
            ])
          ).rowCount
        )
          await pool.query(`CREATE DATABASE ${database}`);
      }
    } catch (error) {
      if (created)
        console.error(
          "Shared database retained for resumable setup; no other worktree was stopped",
        );
      throw error;
    } finally {
      await pool.end();
    }
    return server;
  });
}
export async function ensureWorktreePostgres(root: string) {
  const context = await ensureWorktreeContext(root);
  await readWorktreePostgres(root);
  const server = await ensureShared(root);
  return withSharedLock(root, `schema-${context.id}`, async () => {
    const previous = await readWorktreePostgres(root);
    const password = previous
        ? new URL(previous.urls.CONTROL_DB).password
        : createHmac("sha256", Buffer.from(context.token, "hex"))
            .update(`postgres:${context.project}:${context.id}`)
            .digest("hex"),
      role = context.schema;
    const admin = new Pool({
      connectionString: server.base + "/postgres",
      max: 1,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      lock_timeout: 3000,
    });
    admin.on("error", () => {});
    try {
      if (
        !(await admin.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]))
          .rowCount
      )
        await admin.query(
          `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`,
        );
      for (const binding of bindings) {
        const database = binding.toLowerCase(),
          pool = new Pool({
            connectionString: server.base + "/" + database,
            max: 1,
            connectionTimeoutMillis: 5000,
            statement_timeout: 15000,
            lock_timeout: 3000,
          });
        pool.on("error", () => {});
        try {
          await pool.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
          await pool.query(
            `CREATE SCHEMA IF NOT EXISTS "${role}" AUTHORIZATION "${role}"`,
          );
          await pool.query(
            `ALTER ROLE "${role}" IN DATABASE ${database} SET search_path TO "${role}"`,
          );
        } finally {
          await pool.end();
        }
      }
    } finally {
      await admin.end();
    }
    const urls = Object.fromEntries(
      bindings.map((binding) => {
        const url = new URL(server.base + "/" + binding.toLowerCase());
        url.username = role;
        url.password = password;
        return [binding, url.toString()];
      }),
    );
    const value: WorktreePostgres = {
      version: 2,
      container: server.container,
      root: context.root,
      role,
      schema: context.schema,
      urls,
    };
    await atomicJson(join(root, "state/worktree-postgres.json"), value);
    return value;
  });
}
export async function removeWorktreePostgres(root: string) {
  const value = await readWorktreePostgres(root);
  if (!value) return;
  await withSharedLock(root, "postgres", async (identity) => {
    const server = decodeSharedPostgres(
      await readFile(join(identity.shared, "postgres.json"), "utf8"),
    );
    await verifyShared(server, identity);
    for (const binding of bindings) {
      const pool = new Pool({
        connectionString: server.base + "/" + binding.toLowerCase(),
        max: 1,
        connectionTimeoutMillis: 5000,
        statement_timeout: 15000,
        lock_timeout: 3000,
      });
      pool.on("error", () => {});
      try {
        await pool.query(`DROP SCHEMA IF EXISTS "${value.schema}" CASCADE`);
      } finally {
        await pool.end();
      }
    }
    const pool = new Pool({
      connectionString: server.base + "/postgres",
      max: 1,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      lock_timeout: 3000,
    });
    pool.on("error", () => {});
    try {
      await pool.query(`DROP ROLE IF EXISTS "${value.role}"`);
    } finally {
      await pool.end();
    }
    await rm(join(root, "state/worktree-postgres.json"));
  });
}
// Shared infrastructure outlives an individual worktree.
export async function stopWorktreePostgres(_root: string) {}
