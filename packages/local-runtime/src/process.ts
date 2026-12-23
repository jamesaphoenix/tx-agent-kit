import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schedule,
  Stream,
} from "effect";
import type * as PlatformError from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Scope } from "effect/Scope";
import { errorText } from "@tx-agent-kit/runtime";
import { lock } from "proper-lockfile";
import { LockError, ProcessFailedError, causeCode } from "./errors.ts";
import { makePrivateDirectory } from "./files.ts";

/** How long a process gets to stop by itself. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface CommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs a command to completion and collects stdout, stderr and the exit code. Unlike
 * `spawner.string`, which returns stdout whatever the exit code, callers can tell failure apart.
 */
export const commandOutput = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  command: ChildProcess.Command,
): Effect.Effect<CommandOutput, PlatformError.PlatformError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { exitCode, stdout, stderr };
    }),
  );

/**
 * NodeRuntime.runMain interrupts on SIGINT and SIGTERM only. A closed terminal sends SIGHUP,
 * whose default action exits without running finalizers, so detached supervised process groups
 * kept running. Call this before runMain to re-raise SIGHUP as SIGTERM.
 */
export const stopOnHangup = (): void => {
  process.on("SIGHUP", () => process.kill(process.pid, "SIGTERM"));
};

export interface RunCommandOptions {
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** Leaves stdout to the answer of the CLI. */
  readonly stderrOnly?: boolean | undefined;
}

export interface SpawnSupervisedOptions {
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly shutdownTimeoutMs?: number | undefined;
  readonly stdio?: "inherit" | "pipe" | "ignore" | undefined;
}

export interface SupervisedProcess {
  readonly label: string;
  readonly pid: number;
  readonly waitExit: Effect.Effect<number, ProcessFailedError>;
}

export interface FileLockOptions {
  /** A lock that has not been renewed for this long belongs to a process that died. */
  readonly staleMs?: number | undefined;
  /** How long to wait for whoever holds it. */
  readonly timeoutMs?: number | undefined;
}

/** What a command gets besides our own environment. A silent `pnpm` still reports what it starts. */
const extraEnvironment = (
  program: string,
  env: Readonly<Record<string, string>> = {},
): Record<string, string> =>
  program === "pnpm" && process.env.npm_config_loglevel === "silent"
    ? { npm_config_loglevel: "info", npm_config_reporter: "append-only", ...env }
    : { ...env };

const didNotStart = (program: string) => (error: PlatformError.PlatformError) =>
  new ProcessFailedError({
    program,
    exitCode: 127,
    message: `Failed to start ${program}: ${error.message}`,
  });

/** A command can hold several locks and lose them together. It says so only once. */
let hasLostLock = false;

/**
 * Held until the scope closes. The library also releases it when the process exits. A process that
 * lost its lock stops in the same way as on Ctrl-C.
 */
export const withFileLock = (
  target: string,
  { staleMs = 10_000, timeoutMs = 60_000 }: FileLockOptions = {},
): Effect.Effect<void, LockError, Scope> => {
  const lockError = <Thrown>(thrown: Thrown) =>
    new LockError({ target, code: causeCode(thrown), message: errorText(thrown) });
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        lock(target, {
          realpath: false,
          retries: 0,
          stale: staleMs,
          // The default throws, which ends the process and leaves what it started running.
          onCompromised: () => {
            if (hasLostLock) return;
            hasLostLock = true;
            console.error(
              `Stopping, because another command took the lock on ${target} while this one was paused or the computer slept.`,
            );
            process.kill(process.pid, "SIGTERM");
          },
        }),
      catch: lockError,
    }).pipe(
      Effect.retry({
        while: ({ code }) => code === "ELOCKED",
        schedule: Schedule.spaced("200 millis").pipe(
          Schedule.upTo({ duration: timeoutMs }),
        ),
      }),
    ),
    (release) =>
      Effect.tryPromise({ try: () => release(), catch: lockError }).pipe(
        // Losing the lock has been reported already.
        Effect.catchIf(({ code }) => code === "ERELEASED", () => Effect.void),
        Effect.ignore({ log: "Warn", message: `The lock on ${target} was not released` }),
      ),
    { interruptible: true },
  ).pipe(Effect.asVoid);
};

export interface ProcessSupervisorService {
  readonly runCommand: (
    program: string,
    args: readonly string[],
    options?: RunCommandOptions,
  ) => Effect.Effect<void, ProcessFailedError>;
  readonly runCommandOutput: (
    program: string,
    args: readonly string[],
    options?: RunCommandOptions,
  ) => Effect.Effect<string, ProcessFailedError>;
  /** Starts a long-running process. Closing the scope stops it and everything it started. */
  readonly spawnSupervised: (
    label: string,
    program: string,
    args: readonly string[],
    options?: SpawnSupervisedOptions,
  ) => Effect.Effect<SupervisedProcess, ProcessFailedError, Scope>;
  readonly acquireDirectoryLock: (
    directoryPath: string,
    options?: FileLockOptions,
  ) => Effect.Effect<void, LockError | PlatformError.PlatformError, Scope>;
}

export class ProcessSupervisor extends Context.Service<
  ProcessSupervisor,
  ProcessSupervisorService
>()("@tx-agent-kit/local-runtime/process/ProcessSupervisor") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const runCommand: ProcessSupervisorService["runCommand"] = (
        program,
        args,
        options = {},
      ) =>
        Effect.gen(function* () {
          const exitCode = yield* spawner
            .exitCode(
              ChildProcess.make(program, [...args], {
                cwd: options.cwd,
                env: extraEnvironment(program, options.env),
                extendEnv: true,
                stdin: "inherit",
                stdout: options.stderrOnly ? 2 : "inherit",
                stderr: "inherit",
              }),
            )
            .pipe(Effect.mapError(didNotStart(program)));
          if (exitCode !== 0)
            return yield* new ProcessFailedError({
              program,
              exitCode,
              message: `${program} ${args.join(" ")} exited with code ${exitCode}`,
            });
        });

      const runCommandOutput: ProcessSupervisorService["runCommandOutput"] = (
        program,
        args,
        options = {},
      ) =>
        Effect.gen(function* () {
          const { exitCode, stdout, stderr } = yield* commandOutput(
            spawner,
            ChildProcess.make(program, [...args], {
              cwd: options.cwd,
              env: extraEnvironment(program, options.env),
              extendEnv: true,
              stdin: "ignore",
            }),
          ).pipe(Effect.mapError(didNotStart(program)));
          if (exitCode !== 0)
            return yield* new ProcessFailedError({
              program,
              exitCode,
              message: `${program} ${args.join(" ")} exited with code ${exitCode}: ${stderr.trim()}`,
            });
          return stdout.trim();
        });

      const spawnSupervised: ProcessSupervisorService["spawnSupervised"] = (
        label,
        program,
        args,
        { stdio = "inherit", shutdownTimeoutMs = SHUTDOWN_TIMEOUT_MS, ...options } = {},
      ) =>
        spawner
          .spawn(
            ChildProcess.make(program, [...args], {
              cwd: options.cwd,
              env: extraEnvironment(program, options.env),
              extendEnv: true,
              detached: true,
              stdin: stdio,
              stdout: stdio,
              stderr: stdio,
              killSignal: "SIGTERM",
              forceKillAfter: Duration.millis(shutdownTimeoutMs),
            }),
          )
          .pipe(
            Effect.mapError(didNotStart(program)),
            Effect.map(({ pid, exitCode }) => ({
              label,
              pid,
              waitExit: Effect.mapError(
                exitCode,
                (error) =>
                  new ProcessFailedError({
                    program,
                    exitCode: 1,
                    message: `${label} terminated unexpectedly: ${error.message}`,
                  }),
              ),
            })),
          );

      const acquireDirectoryLock: ProcessSupervisorService["acquireDirectoryLock"] = (
        directoryPath,
        options,
      ) =>
        Effect.gen(function* () {
          const directory = path.resolve(directoryPath);
          yield* makePrivateDirectory(fs, directory);
          yield* withFileLock(directory, options);
        });

      return {
        runCommand,
        runCommandOutput,
        spawnSupervised,
        acquireDirectoryLock,
      };
    }),
  );
}
