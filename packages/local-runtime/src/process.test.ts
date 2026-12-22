import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

  // runMain interrupts on SIGINT and SIGTERM only. A closed terminal sends SIGHUP, whose default
  // action exits at once without finalizers, so detached children such as wrangler and vite were
  // left running.
  it("stops supervised children when the main process receives SIGHUP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-runtime-hangup-"));
    const pidFile = join(dir, "child.pid");
    const main = spawn(
      process.execPath,
      ["--import", "tsx", join(import.meta.dirname, "fixtures/hangup-main.ts"), pidFile],
      { cwd: resolve(import.meta.dirname, "../../.."), stdio: "ignore" },
    );
    const exited = new Promise((done) => main.once("exit", done));
    let childPid = 0;
    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      const deadline = Date.now() + 10_000;
      while (childPid === 0) {
        if (Date.now() > deadline) throw new Error("supervised child did not start");
        childPid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
        await new Promise((done) => setTimeout(done, 25));
      }
      main.kill("SIGHUP");
      await exited;
      const stopBy = Date.now() + 3_000;
      while (isAlive(childPid) && Date.now() < stopBy) {
        await new Promise((done) => setTimeout(done, 25));
      }
      expect(isAlive(childPid)).toBe(false);
    } finally {
      main.kill("SIGKILL");
      if (childPid > 0 && isAlive(childPid)) process.kill(childPid, "SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
