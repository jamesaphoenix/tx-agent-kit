import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect, Option } from "effect";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  LocalDatabase,
  LocalServicesLive,
  repositoryIdentity,
  sharedPostgresContainerName,
  type LocalDatabaseService,
  type WorktreeDatabase,
} from "./index";

const exec = promisify(execFile);
const run = <A, E>(use: (database: LocalDatabaseService) => Effect.Effect<A, E>) =>
  Effect.runPromise(LocalDatabase.use(use).pipe(Effect.provide(LocalServicesLive)));
const ensure = (root: string) =>
  run((database) => database.ensureWorktreeDatabase(root));

let repository = "";
let alpha = "";
let beta = "";

/** Runs one query on a worktree's own login. */
const query = async (database: WorktreeDatabase, sql: string) => {
  const pool = new Pool({ connectionString: database.urls.SHARD_0, max: 1 });
  try {
    return (await pool.query<Record<string, string>>(sql)).rows;
  } finally {
    await pool.end();
  }
};
const owners = async (database: WorktreeDatabase) =>
  (await query(database, "SELECT owner FROM notes")).map(({ owner }) => owner);

beforeAll(async () => {
  repository = await mkdtemp(join(tmpdir(), "local-runtime-database-"));
  const git = (...args: readonly string[]) => exec("git", ["-C", repository, ...args]);
  await git("init", "-b", "main");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.test");
  await git("commit", "--allow-empty", "-m", "init");
  alpha = join(repository, ".worktrees/alpha");
  beta = join(repository, ".worktrees/beta");
  await git("worktree", "add", "-b", "alpha", alpha);
  await git("worktree", "add", "-b", "beta", beta);
});

afterAll(async () => {
  const { project } = await repositoryIdentity(repository);
  await exec("docker", ["rm", "-fv", sharedPostgresContainerName(project)]);
  await rm(repository, { recursive: true, force: true });
});

it("shares one server, where each worktree sees only its own data", async () => {
  const [first, again, other] = await Promise.all([
    ensure(alpha),
    ensure(alpha),
    ensure(beta),
  ]);
  expect(again).toEqual(first);
  expect(other.container).toBe(first.container);
  expect(other.schema).not.toBe(first.schema);

  await query(first, "CREATE TABLE notes AS SELECT 'alpha' AS owner");
  await query(other, "CREATE TABLE notes AS SELECT 'beta' AS owner");
  expect(await owners(first)).toEqual(["alpha"]);
  expect(await owners(other)).toEqual(["beta"]);
  await expect(
    query(first, `SELECT owner FROM "${other.schema}".notes`),
  ).rejects.toThrow("permission denied");
  await expect(
    query(first, "CREATE TABLE public.notes (owner text)"),
  ).rejects.toThrow("permission denied");
});

it("keeps its data when the server stops, and dev doctor sees both", async () => {
  const connectivity = async () =>
    (await run((database) => database.checkWorktreeDatabase(alpha))).at(-1);
  const before = await ensure(alpha);
  expect(await connectivity()).toMatchObject({ id: "postgres-connectivity", status: "pass" });
  await run((database) => database.stopSharedDatabase(alpha));
  await expect(owners(before)).rejects.toThrow("ECONNREFUSED");
  expect(await connectivity()).toMatchObject({ id: "postgres-connectivity", status: "warn" });
  expect(await owners(await ensure(alpha))).toEqual(["alpha"]);
});

it("finds its data again after a descriptor was lost", async () => {
  const before = await ensure(alpha);
  const { shared } = await repositoryIdentity(alpha);
  for (const file of [
    join(alpha, "state/worktree-postgres.json"),
    join(shared, "postgres.json"),
  ]) {
    const saved = await readFile(file, "utf8");
    await rm(file);
    expect(await ensure(alpha)).toEqual(before);
    expect(await readFile(file, "utf8")).toBe(saved);
  }
  expect(await owners(before)).toEqual(["alpha"]);
});

it("resets one worktree and leaves the other alone", async () => {
  // As after a restart of the computer.
  await run((database) => database.stopSharedDatabase(alpha));
  await run((database) => database.resetWorktreeDatabase(alpha));
  const reset = await ensure(alpha);
  await expect(owners(reset)).rejects.toThrow('relation "notes" does not exist');
  await query(reset, "CREATE TABLE notes AS SELECT 'new' AS owner");
  expect(await owners(reset)).toEqual(["new"]);
  expect(await owners(await ensure(beta))).toEqual(["beta"]);
});

it("removes one worktree's schema and login and leaves the other alone", async () => {
  const removed = await ensure(alpha);
  await run((database) => database.stopSharedDatabase(alpha));
  await run((database) => database.removeWorktreeDatabase(alpha));
  expect(await run((database) => database.readWorktreeDatabase(alpha))).toEqual(
    Option.none(),
  );
  const kept = await ensure(beta);
  for (const names of [
    "SELECT nspname AS name FROM pg_namespace",
    "SELECT rolname AS name FROM pg_roles",
  ]) {
    const existing = await query(kept, names);
    expect(existing).toContainEqual({ name: kept.schema });
    expect(existing).not.toContainEqual({ name: removed.schema });
  }
  expect(
    await query(kept, "SELECT rolname AS name FROM pg_roles WHERE rolname LIKE '%_tenant'"),
  ).toEqual([{ name: `${kept.schema}_tenant` }]);
  expect(await owners(kept)).toEqual(["beta"]);
});

it("can still be reset when its container was deleted", async () => {
  const { container } = await ensure(beta);
  await exec("docker", ["rm", "-fv", container]);
  await run((database) => database.resetWorktreeDatabase(beta));
  await expect(owners(await ensure(beta))).rejects.toThrow(
    'relation "notes" does not exist',
  );
});
