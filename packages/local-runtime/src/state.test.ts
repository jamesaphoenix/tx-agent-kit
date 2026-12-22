import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  LocalRuntimeLive,
  WorktreeState,
  availablePort,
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

  it("knows a running dev stack by the process and the checkout it was started in", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-active-"));
    const runtime = {
      root,
      pid: process.pid,
      startedAt: "2026-12-22T09:00:00.000Z",
      services: ["api"],
    };
    const active = async (content: string) => {
      await writeFile(join(root, "state/runtime.json"), content);
      return runLocal(WorktreeState.use((state) => state.readActiveRuntime(root)));
    };
    try {
      await mkdir(join(root, "state"));
      expect(await active(JSON.stringify(runtime))).toEqual(Option.some(runtime));
      for (const stale of [
        JSON.stringify({ ...runtime, pid: 999_999 }),
        JSON.stringify({ ...runtime, root: "/another/checkout" }),
        "{",
      ])
        expect(await active(stale)).toEqual(Option.none());
    } finally {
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
