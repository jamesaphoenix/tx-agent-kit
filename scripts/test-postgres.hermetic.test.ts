import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forTenant, openNodeAppEnv } from "@tx-agent-kit/runtime";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { migratePostgres, migrationsFolder } from "./postgres-migrations";
import { createDatabases } from "./test-postgres";

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();

it("removes its own server together with the volume that holds its data", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", undefined);
  const { urls, dispose } = await createDatabases();
  const { port } = new URL(urls.CONTROL_DB);
  const [server = ""] = docker("ps", "--format", "{{.Names}} {{.Ports}}")
    .split("\n")
    .filter((line) => line.includes(`:${port}->`))
    .map((line) => line.split(" ")[0]);
  const volume = docker("inspect", "--format", "{{(index .Mounts 0).Name}}", server);

  await dispose();
  expect(docker("ps", "--all", "--quiet", "--filter", `name=${server}`)).toBe("");
  expect(docker("volume", "ls", "--quiet", "--filter", `name=${volume}`)).toBe("");
});

it("says why a migration failed when the server ends its connection", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", undefined);
  const { urls, dispose } = await createDatabases();
  const root = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    const migration = join(root, migrationsFolder("control"), "20270101000000_lost");
    await mkdir(migration, { recursive: true });
    await writeFile(
      join(migration, "migration.sql"),
      "SELECT pg_terminate_backend(pg_backend_pid());",
    );
    const empty = Object.assign(new URL(urls.CONTROL_DB), { pathname: "postgres" }).href;
    await expect(migratePostgres(empty, "control", root)).rejects.toThrow(
      "terminating connection due to administrator command",
    );
  } finally {
    await rm(root, { recursive: true });
    await dispose();
  }
});

it("gives a login that is no superuser the role for one organization, however often it migrates", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", undefined);
  const { urls, dispose } = await createDatabases();
  const admin = new Client({ connectionString: urls.CONTROL_DB });
  const urlOf = (login: string) =>
    Object.assign(new URL(urls.SHARD_0), { username: login, pathname: login }).href;
  try {
    await admin.connect();
    for (const statement of [
      "CREATE ROLE app LOGIN CREATEROLE",
      "CREATE DATABASE app OWNER app",
      "CREATE ROLE weak LOGIN",
      "CREATE DATABASE weak OWNER weak",
    ])
      await admin.query(statement);

    await migratePostgres(urlOf("app"), "tenant");
    await migratePostgres(urlOf("app"), "tenant");
    const app = openNodeAppEnv({ urls: { ...urls, SHARD_0: urlOf("app") } });
    expect(
      await forTenant(app.env.SHARD_0, "first")
        .prepare("SELECT current_user AS role, count(*) AS rows FROM audit_log")
        .first(),
    ).toEqual({ role: "app_tenant", rows: 0 });
    await app.dispose();

    await expect(migratePostgres(urlOf("weak"), "tenant")).rejects.toThrow(
      "permission denied to create role",
    );
    // An administrator can make it instead.
    await admin.query("CREATE ROLE weak_tenant");
    await admin.query("GRANT weak_tenant TO weak");
    await migratePostgres(urlOf("weak"), "tenant");
  } finally {
    await admin.end();
    await dispose();
  }
});

it("still says why it made no databases when it cannot remove them either", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", "postgres://postgres@127.0.0.1:1/postgres");
  const warn = vi.spyOn(console, "warn").mockReturnValue();
  await expect(createDatabases()).rejects.toThrow("ECONNREFUSED");
  expect(warn).toHaveBeenCalledWith(
    "The test databases were not removed",
    expect.objectContaining({ code: "ECONNREFUSED" }),
  );
});
