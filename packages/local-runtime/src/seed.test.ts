import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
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

/** Resets a checkout whose database does this. */
const reset = (root: string, resetDatabase: Effect.Effect<void, LocalRuntimeFailure>) =>
  Effect.runPromise(
    LocalSeed.use((seed) => seed.resetLocalState(root, true)).pipe(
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

  it("refuses while this checkout's dev stack runs", async () => {
    const { root, hasLogin } = await seededCheckout();
    await writeFile(
      join(root, "state/runtime.json"),
      JSON.stringify({
        root,
        pid: process.pid,
        startedAt: "2026-12-22T09:00:00.000Z",
        services: ["api"],
      }),
    );
    await expect(
      reset(root, Effect.die("the database must not be touched")),
    ).rejects.toMatchObject({ code: "RUNTIME_ACTIVE" });
    expect(hasLogin()).toBe(true);
  });
});
