import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { lock } from "proper-lockfile";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalDatabase,
  LocalRuntimeError,
  LocalSeed,
  ProcessSupervisor,
  WorktreeState,
  localStateDir,
  type LocalRuntimeFailure,
} from "./index";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A checkout with an auth secret and a saved login. */
const seededCheckout = async () => {
  const root = await mkdtemp(join(tmpdir(), "local-runtime-seed-"));
  roots.push(root);
  await exec("git", ["init", "-b", "main", root]);
  const secret = join(localStateDir(root), "dev.env");
  const login = join(localStateDir(root), "owner-context.json");
  await mkdir(localStateDir(root), { recursive: true });
  await writeFile(secret, "AUTH_SECRET=test");
  await writeFile(login, JSON.stringify({ email: "owner@example.test", password: "secret" }));
  return { root, hasLogin: () => existsSync(login), hasSecret: () => existsSync(secret) };
};

/** Calls the service with a database whose reset does this. */
const withSeed = <A>(
  use: (seed: LocalSeed["Service"]) => Effect.Effect<A, LocalRuntimeFailure>,
  resetDatabase: Effect.Effect<void, LocalRuntimeFailure> = Effect.void,
) =>
  Effect.runPromise(
    LocalSeed.use(use).pipe(
      Effect.provide(
        LocalSeed.Live.pipe(
          Layer.provide([
            Layer.mock(LocalDatabase, { resetWorktreeDatabase: () => resetDatabase }),
            WorktreeState.Live,
            ProcessSupervisor.Live,
          ]),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

describe("LocalSeed.ensureAuthSecret", () => {
  it("makes a secret that only this person can read, once", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-seed-"));
    roots.push(root);
    const secret = await withSeed((seed) => seed.ensureAuthSecret(root));
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(join(localStateDir(root), "dev.env"))).mode & 0o777).toBe(0o600);
    expect(await withSeed((seed) => seed.ensureAuthSecret(root))).toBe(secret);
  });

  it("names the file that has no secret, and leaves it alone", async () => {
    const { root } = await seededCheckout();
    const file = join(localStateDir(root), "dev.env");
    await writeFile(file, "SOMETHING_ELSE=1\n");
    await expect(withSeed((seed) => seed.ensureAuthSecret(root))).rejects.toMatchObject({
      code: "MISSING_AUTH_SECRET",
      message: expect.stringContaining(file),
    });
    expect(await readFile(file, "utf8")).toBe("SOMETHING_ELSE=1\n");
  });
});

const reset = (root: string, resetDatabase: Effect.Effect<void, LocalRuntimeFailure>) =>
  withSeed((seed) => seed.resetLocalState(root, true), resetDatabase);

describe("LocalSeed.resetLocalState", () => {
  it("empties the database first, then removes saved logins but not the auth secret", async () => {
    const { root, hasLogin, hasSecret } = await seededCheckout();
    let hadLogin = false;
    const outcome = await reset(
      root,
      Effect.sync(() => {
        hadLogin = hasLogin();
      }),
    );
    expect(outcome).toEqual({ reset: true, root });
    expect(hadLogin).toBe(true);
    expect(hasLogin()).toBe(false);
    expect(hasSecret()).toBe(true);
  });

  it("keeps the logins when the database cannot be emptied", async () => {
    const { root, hasLogin } = await seededCheckout();
    await expect(
      reset(root, Effect.fail(new LocalRuntimeError({ code: "DOWN", message: "It is down" }))),
    ).rejects.toThrow("It is down");
    expect(hasLogin()).toBe(true);
  });

  it("refuses while this checkout's dev stack runs, but not for what a killed one left", async () => {
    const { root, hasLogin } = await seededCheckout();
    // Another program can have the process id of one that was killed.
    await writeFile(
      join(root, "state/runtime.json"),
      JSON.stringify({
        root,
        pid: process.pid,
        startedAt: "2026-12-22T09:00:00.000Z",
        services: ["api"],
      }),
    );
    const release = await lock(join(root, "state/dev"), { realpath: false, update: 1_000 });
    await expect(
      reset(root, Effect.die("the database must not be touched")),
    ).rejects.toMatchObject({ code: "RUNTIME_ACTIVE" });
    expect(hasLogin()).toBe(true);

    await release();
    const left = join(root, "state/dev.lock");
    const nineSecondsAgo = Date.now() / 1_000 - 9;
    await mkdir(left);
    await utimes(left, nineSecondsAgo, nineSecondsAgo);
    await reset(root, Effect.void);
    expect(hasLogin()).toBe(false);
  });
});
