import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { lock } from "proper-lockfile";
import { describe, expect, it } from "vitest";
import {
  LocalRuntimeLive,
  WorktreeState,
  availablePort,
  ensureWorktreeContext,
  redactDatabaseUrl,
  redactDatabaseUrlsInText,
  worktreeSuffix,
} from "./index";

const runLocal = <A, E>(effect: Effect.Effect<A, E, WorktreeState>) =>
  Effect.runPromise(effect.pipe(Effect.provide(LocalRuntimeLive)));

describe("WorktreeState", () => {
  it("computes deterministic worktree suffixes and allocates available ports", async () => {
    expect(worktreeSuffix("/tmp/a")).toBe(worktreeSuffix("/tmp/a"));
    expect(worktreeSuffix("/tmp/a")).not.toBe(worktreeSuffix("/tmp/b"));
    expect(worktreeSuffix("/tmp/a")).toMatch(/^[a-f0-9]{10}$/);

    const port = await Effect.runPromise(availablePort(0));
    expect(port).toBeGreaterThan(1023);
  });

  it("redacts the passwords of database URLs, alone and inside text", () => {
    expect(
      redactDatabaseUrl("postgres://wt_abc:supersecret@127.0.0.1:5432/control_db"),
    ).toBe("postgres://wt_abc:***@127.0.0.1:5432/control_db");
    expect(redactDatabaseUrl("postgres://wt_abc@127.0.0.1:5432/control_db")).toBe(
      "postgres://wt_abc@127.0.0.1:5432/control_db",
    );
    expect(
      redactDatabaseUrl("postgresql://app:my@secret123@db.internal:5432/prod"),
    ).toBe("postgresql://app:***@db.internal:5432/prod");
    expect(
      redactDatabaseUrl("postgres://:secret123@db.internal:5432/prod"),
    ).toBe("postgres://:***@db.internal:5432/prod");
    expect(
      redactDatabaseUrlsInText(
        "connect failed: postgresql://app:my@secret123@db.internal:5432/prod, postgres://:pw2@db:5432/s0, host=db password='my secret' password=\"other\\\"pw\" password=plainpw",
      ),
    ).toBe(
      "connect failed: postgresql://app:***@db.internal:5432/prod, postgres://:***@db:5432/s0, host=db password=*** password=*** password=***",
    );
  });

  it("knows a running dev stack by its lock, or by its API while it is paused", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "local-runtime-active-")));
    const runtime = {
      root,
      pid: process.pid,
      startedAt: "2026-12-22T09:00:00.000Z",
      services: ["api"],
    };
    const active = async (content = JSON.stringify(runtime)) => {
      await writeFile(join(root, "state/runtime.json"), content);
      return runLocal(WorktreeState.use((state) => state.readActiveRuntime(root)));
    };
    let answersAs = "another-worktree";
    const api = createServer((_request, response) => {
      response.setHeader("x-tx-worktree", answersAs);
      response.end();
    });
    try {
      execFileSync("git", ["init", "-q"], { cwd: root });
      await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
      const address = api.address();
      if (!address || typeof address === "string") throw new Error("Expected a port");
      const context = await ensureWorktreeContext(root);
      await writeFile(
        join(root, "state/worktree.json"),
        JSON.stringify({ ...context, ports: { ...context.ports, api: address.port } }),
      );

      const release = await lock(join(root, "state/dev"), { realpath: false, update: 1_000 });
      expect(await active()).toEqual(Option.some(runtime));
      for (const stale of [
        JSON.stringify({ ...runtime, pid: 999_999 }),
        JSON.stringify({ ...runtime, root: "/another/checkout" }),
        "{",
      ])
        expect(await active(stale)).toEqual(Option.none());
      await release();

      // One that was killed leaves its lock behind, and any program can get its process id.
      const left = join(root, "state/dev.lock");
      const nineSecondsAgo = Date.now() / 1_000 - 9;
      await mkdir(left);
      await utimes(left, nineSecondsAgo, nineSecondsAgo);
      expect(await active()).toEqual(Option.none());

      answersAs = context.id;
      expect(await active()).toEqual(Option.some(runtime));
    } finally {
      api.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("redacts libpq passwords linearly without catastrophic backtracking on unclosed backslash runs", () => {
    expect(
      redactDatabaseUrlsInText(
        "connect failed: host=db.internal password='escaped\\'secret' user=app",
      ),
    ).toBe("connect failed: host=db.internal password=*** user=app");

    const adversarial = `password='${"\\".repeat(10_000)} `;
    const started = performance.now();
    const result = redactDatabaseUrlsInText(adversarial);
    expect(performance.now() - started).toBeLessThan(200);
    expect(result).toBe(adversarial);
  });

  // spawner.string collects stdout without checking the exit code, so a failed git command
  // returned "" and repositoryRoot succeeded with an empty path outside any repository.
  it("fails repositoryRoot outside a git repository, with git's own message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-runtime-no-repo-"));
    try {
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.repositoryRoot(dir);
        }).pipe(Effect.provide(LocalRuntimeLive)),
      );
      expect(exit._tag).toBe("Failure");
      expect(JSON.stringify(exit)).toMatch(/not a git repository/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
