import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duration, Effect } from "effect";
import { describe, expect, it } from "vitest";
import { LocalRuntimeLive, ProcessSupervisor } from "./index";

describe("ProcessSupervisor", () => {
  it("runs commands and captures output or fails with typed ProcessFailedError", async () => {
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const proc = yield* ProcessSupervisor;
        return yield* proc.runCommandOutput(process.execPath, [
          "-e",
          "process.stdout.write('hello-effect')",
        ]);
      }).pipe(Effect.provide(LocalRuntimeLive)),
    );
    expect(out).toBe("hello-effect");

    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const proc = yield* ProcessSupervisor;
        return yield* proc.runCommand(process.execPath, ["-e", "process.exit(3)"]);
      }).pipe(Effect.provide(LocalRuntimeLive)),
    );
    expect(exit._tag).toBe("Failure");

    const failedOutput = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const proc = yield* ProcessSupervisor;
        return yield* proc.runCommandOutput(process.execPath, [
          "-e",
          "process.stdout.write('partial');process.stderr.write('real-cause');process.exit(3)",
        ]);
      }).pipe(Effect.provide(LocalRuntimeLive)),
    );
    expect(failedOutput._tag).toBe("Failure");
    expect(JSON.stringify(failedOutput)).toContain('"exitCode":3');
    expect(JSON.stringify(failedOutput)).toContain("real-cause");
  });

  it("releases directory lock cleanly when scope exits or fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-runtime-lock-"));
    const target = join(dir, "state");
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const proc = yield* ProcessSupervisor;
            yield* proc.acquireDirectoryLock(target);
            yield* Effect.tryPromise(() => access(`${target}.lock`));
          }),
        ).pipe(Effect.provide(LocalRuntimeLive)),
      );
      await expect(access(`${target}.lock`)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("terminates supervised child processes cleanly when scope closes", async () => {
    let spawnedPid = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const proc = yield* ProcessSupervisor;
          const child = yield* proc.spawnSupervised(
            "sleeper",
            process.execPath,
            ["-e", "setInterval(() => {}, 1000)"],
            { stdio: "ignore", shutdownTimeoutMs: 500 },
          );
          spawnedPid = child.pid;
          yield* Effect.sleep(Duration.millis(50));
        }),
      ).pipe(Effect.provide(LocalRuntimeLive)),
    );

    expect(spawnedPid).toBeGreaterThan(0);
    // Give OS a brief tick to reap the terminated child
    await new Promise((done) => setTimeout(done, 100));
    let alive = false;
    try {
      process.kill(spawnedPid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });
});
