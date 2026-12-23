import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Duration, Effect } from "effect";
import { describe, expect, it } from "vitest";
import { causeCode, LocalRuntimeLive, ProcessSupervisor } from "./index";

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (causeCode(error) === "ESRCH") return false;
    throw error;
  }
};

/** Runs a main process that holds two locks and supervises a child, ends it, and tells what is left. */
const endMain = async (end: (main: ChildProcess, locks: string[]) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "local-runtime-main-"));
  const pidFile = join(dir, "child.pid");
  const state = join(dir, "state");
  const dev = join(state, "dev");
  const locks = [`${state}.lock`, `${dev}.lock`];
  const main = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      join(import.meta.dirname, "fixtures/dev-main.ts"),
      pidFile,
      state,
      dev,
    ],
    { cwd: resolve(import.meta.dirname, "../../.."), stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  main.stderr.on("data", (chunk) => (stderr += chunk));
  const closed = new Promise<number | null>((done) => main.once("close", done));
  let childPid = 0;
  try {
    const deadline = Date.now() + 30_000;
    while (childPid === 0) {
      if (Date.now() > deadline) throw new Error(`supervised child did not start: ${stderr}`);
      if (existsSync(pidFile)) childPid = Number(await readFile(pidFile, "utf8"));
      await new Promise((done) => setTimeout(done, 25));
    }
    await end(main, locks);
    const code = await closed;
    const stopBy = Date.now() + 3_000;
    while (isAlive(childPid) && Date.now() < stopBy) {
      await new Promise((done) => setTimeout(done, 25));
    }
    return { code, stderr, childRuns: isAlive(childPid), isLocked: locks.some(existsSync) };
  } finally {
    main.kill("SIGKILL");
    if (childPid > 0 && isAlive(childPid)) process.kill(childPid, "SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
};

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
    expect(isAlive(spawnedPid)).toBe(false);
  });

  // runMain interrupts on SIGINT and SIGTERM only. A closed terminal sends SIGHUP, whose default
  // action exits at once without finalizers, so detached children such as wrangler and vite were
  // left running.
  it("stops supervised children when the main process receives SIGHUP", async () => {
    const { childRuns } = await endMain(async (main) => {
      main.kill("SIGHUP");
    });
    expect(childRuns).toBe(false);
  }, 60_000);

  // The lock library throws by default, which ended the main process without finalizers as well.
  it("stops supervised children when another process took over its locks, and says so once", async () => {
    const ended = await endMain(async (_main, locks) => {
      for (const lock of locks) {
        await rm(lock, { recursive: true });
        await mkdir(lock);
      }
    });
    expect(ended).toEqual({
      code: 130,
      stderr: expect.stringMatching(/^Stopping, because another command took the lock on .+\.\n$/),
      childRuns: false,
      isLocked: true,
    });
  }, 60_000);
});
