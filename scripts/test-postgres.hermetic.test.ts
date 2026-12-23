import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

it("still says why it made no databases when it cannot remove them either", async () => {
  vi.stubEnv("TEST_POSTGRES_ADMIN_URL", "postgres://postgres@127.0.0.1:1/postgres");
  const warn = vi.spyOn(console, "warn").mockReturnValue();
  await expect(createDatabases()).rejects.toThrow("ECONNREFUSED");
  expect(warn).toHaveBeenCalledWith(
    "The test databases were not removed",
    expect.objectContaining({ code: "ECONNREFUSED" }),
  );
});
