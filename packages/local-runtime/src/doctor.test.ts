import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { lock } from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocalDoctor,
  LocalRuntimeLive,
  LocalSeed,
  ensureWorktreeContext,
  repositoryIdentity,
  sharedPostgresContainerName,
} from "./index";

let root = "";
let stopDevStack: (() => Promise<void>) | undefined;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "local-runtime-doctor-")));
  await promisify(execFile)("git", ["init", "-b", "main", root]);
});
afterEach(async () => {
  await stopDevStack?.();
  stopDevStack = undefined;
  await rm(root, { recursive: true, force: true });
});

const status = () =>
  Effect.runPromise(
    LocalDoctor.use((doctor) => doctor.readStatusSnapshot(root)).pipe(
      Effect.provide(LocalRuntimeLive),
    ),
  );
const doctor = () =>
  Effect.runPromise(
    LocalDoctor.use((service) => service.runDoctor(root)).pipe(
      Effect.provide(LocalRuntimeLive),
    ),
  );
const save = (name: string, content: object) =>
  writeFile(join(root, "state", name), JSON.stringify(content));
/** What `pnpm dev` holds, and saves once the API answers. Nothing listens on its ports here. */
const runDevStack = async () => {
  stopDevStack = await lock(join(root, "state/dev"), { realpath: false, update: 1_000 });
  await save("runtime.json", {
    root,
    pid: process.pid,
    startedAt: "2026-12-22T09:00:00.000Z",
    services: ["api", "worker", "web"],
  });
};

describe("the status of a checkout", () => {
  it("is empty before it has been set up, and reading it creates nothing", async () => {
    expect(await status()).toEqual({
      root,
      worktreeId: null,
      postgresSchema: null,
      postgresUrls: null,
      apiUrl: null,
      webUrl: null,
      devtoolsMcpUrl: null,
      runtime: null,
      persona: "owner",
      organization: null,
      workspace: null,
      seeded: false,
      temporal: null,
    });
    expect(existsSync(join(root, "state"))).toBe(false);
  });

  it("shows addresses, login and database, but no password", async () => {
    const { id, schema, ports } = await ensureWorktreeContext(root);
    const { project } = await repositoryIdentity(root);
    const password = "e".repeat(64);
    const urls = (secret: string) => ({
      CONTROL_DB: `postgres://${schema}:${secret}@127.0.0.1:55432/control_db`,
      SHARD_0: `postgres://${schema}:${secret}@127.0.0.1:55432/shard_0`,
      SHARD_1: `postgres://${schema}:${secret}@127.0.0.1:55432/shard_1`,
    });
    await save("worktree-postgres.json", {
      container: sharedPostgresContainerName(project),
      root,
      schema,
      role: schema,
      urls: urls(password),
    });
    await Effect.runPromise(
      LocalSeed.use((seed) =>
        seed.writePersonaContext(root, "owner", {
          email: "owner@example.test",
          password,
          tenantId: "org_1",
          workspaceId: "ws_1",
        }),
      ).pipe(Effect.provide(LocalRuntimeLive)),
    );
    const stopped = await status();
    expect(stopped).toMatchObject({
      worktreeId: id,
      postgresSchema: schema,
      postgresUrls: urls("***"),
      apiUrl: `http://127.0.0.1:${ports.api}`,
      webUrl: `http://localhost:${ports.web}`,
      devtoolsMcpUrl: `http://127.0.0.1:${ports.devtoolsMcp}/mcp`,
      runtime: null,
      organization: "org_1",
      workspace: "ws_1",
      seeded: true,
    });
    expect(JSON.stringify(stopped)).not.toContain(password);

    await runDevStack();
    expect((await status()).runtime?.services).toEqual(["api", "worker", "web"]);
  });
});

describe("the doctor", () => {
  const results = async () => {
    const { ok, checks } = await doctor();
    return { ok, checks: Object.fromEntries(checks.map(({ id, status: result }) => [id, result])) };
  };
  const messageOf = async (check: string) =>
    (await doctor()).checks.find(({ id }) => id === check)?.message;

  it("warns about what has not been set up yet, and sets nothing up", async () => {
    expect(await results()).toEqual({
      ok: true,
      checks: {
        "worktree-context": "warn",
        "local-secrets": "warn",
        "postgres-manifest": "warn",
        "local-seed": "warn",
        "dev-runtime": "warn",
      },
    });
    expect(existsSync(join(root, "state"))).toBe(false);
  });

  it("fails when pnpm dev runs but its API does not answer, and says why", async () => {
    await ensureWorktreeContext(root);
    await runDevStack();
    expect(await results()).toMatchObject({
      ok: false,
      checks: { "worktree-context": "pass", "dev-runtime": "fail", "devtools-mcp": "warn" },
    });
    // Which reason depends on whether another `pnpm dev` on this computer uses these ports.
    expect(await messageOf("dev-runtime")).toMatch(/does not answer for worktree \S+: \w/);
    expect(await messageOf("devtools-mcp")).toMatch(/does not answer at \S+: \w/);
  });
});
