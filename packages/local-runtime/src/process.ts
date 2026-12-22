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
import { lock } from "proper-lockfile";
import {
  LocalRuntimeError,
  LockError,
  ProcessFailedError,
  causeCode,
  causeMessage,
} from "./errors.ts";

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
      return { exitCode: Number(exitCode), stdout, stderr };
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

const buildPnpmEnv = (
  program: string,
  extra?: Readonly<Record<string, string>>,
): Record<string, string> => {
  const env: Record<string, string> = {};
  if (program === "pnpm" && process.env.npm_config_loglevel === "silent") {
    env.npm_config_loglevel = "info";
    env.npm_config_reporter = "append-only";
  }
  if (process.env.CHOKIDAR_USEPOLLING !== undefined) {
    env.CHOKIDAR_USEPOLLING = process.env.CHOKIDAR_USEPOLLING;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      env[key] = value;
    }
  }
  return env;
};

const signalProcessGroup = (pid: number, signal: NodeJS.Signals): void => {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process group already exited.
    }
  }
};

/** Held until the scope closes. The library also releases it when the process exits. */
export const withFileLock = (
  target: string,
  { staleMs = 10_000, timeoutMs = 60_000 }: FileLockOptions = {},
): Effect.Effect<void, LockError, Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => lock(target, { realpath: false, retries: 0, stale: staleMs }),
      catch: (cause) =>
        new LockError({ target, code: causeCode(cause), message: causeMessage(cause) }),
    }).pipe(
      Effect.retry({
        while: ({ code }) => code === "ELOCKED",
        schedule: Schedule.spaced("200 millis").pipe(
          Schedule.upTo({ duration: timeoutMs }),
        ),
      }),
    ),
    (release) => Effect.ignore(Effect.tryPromise(() => release())),
    { interruptible: true },
  ).pipe(Effect.asVoid);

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
  readonly spawnSupervised: (
    label: string,
    program: string,
    args: readonly string[],
    options?: SpawnSupervisedOptions,
  ) => Effect.Effect<SupervisedProcess, ProcessFailedError, Scope>;
  readonly acquireDirectoryLock: (
    directoryPath: string,
    options?: FileLockOptions,
  ) => Effect.Effect<void, LockError | LocalRuntimeError, Scope>;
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

      const runCommand = (
        program: string,
        args: readonly string[],
        options: RunCommandOptions = {},
      ): Effect.Effect<void, ProcessFailedError> =>
        Effect.gen(function* () {
          const env = buildPnpmEnv(program, options.env);
          const cmd = ChildProcess.make(program, [...args], {
            cwd: options.cwd,
            env,
            extendEnv: true,
            stdin: "inherit",
            stdout: options.stderrOnly ? 2 : "inherit",
            stderr: "inherit",
          });
          const code = yield* spawner.exitCode(cmd).pipe(
            Effect.mapError(
              (error) =>
                new ProcessFailedError({
                  program,
                  exitCode: 127,
                  message: `Failed to execute ${program}: ${error.message}`,
                }),
            ),
          );
          if (code !== 0) {
            return yield* new ProcessFailedError({
              program,
              exitCode: code,
              message: `${program} ${args.join(" ")} exited with code ${code}`,
            });
          }
        });

      const runCommandOutput = (
        program: string,
        args: readonly string[],
        options: RunCommandOptions = {},
      ): Effect.Effect<string, ProcessFailedError> =>
        Effect.gen(function* () {
          const env = buildPnpmEnv(program, options.env);
          const cmd = ChildProcess.make(program, [...args], {
            cwd: options.cwd,
            env,
            extendEnv: true,
            stdin: "ignore",
          });
          const output = yield* commandOutput(spawner, cmd).pipe(
            Effect.mapError(
              (error) =>
                new ProcessFailedError({
                  program,
                  exitCode: 127,
                  message: `Failed to execute ${program}: ${error.message}`,
                }),
            ),
          );
          if (output.exitCode !== 0) {
            return yield* new ProcessFailedError({
              program,
              exitCode: output.exitCode,
              message: `${program} ${args.join(" ")} exited with code ${output.exitCode}: ${output.stderr.trim()}`,
            });
          }
          return output.stdout.trim();
        });

      const spawnSupervised = (
        label: string,
        program: string,
        args: readonly string[],
        options: SpawnSupervisedOptions = {},
      ): Effect.Effect<SupervisedProcess, ProcessFailedError, Scope> => {
        const timeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
        const stdio = options.stdio ?? "inherit";
        const env = buildPnpmEnv(program, options.env);
        const cmd = ChildProcess.make(program, [...args], {
          cwd: options.cwd,
          env,
          extendEnv: true,
          detached: true,
          stdin: stdio,
          stdout: stdio,
          stderr: stdio,
          killSignal: "SIGTERM",
          forceKillAfter: Duration.millis(timeoutMs),
        });

        return Effect.acquireRelease(
          spawner.spawn(cmd).pipe(
            Effect.mapError(
              (error) =>
                new ProcessFailedError({
                  program,
                  exitCode: 127,
                  message: `Failed to spawn ${label} (${program}): ${error.message}`,
                }),
            ),
          ),
          (handle) =>
            Effect.gen(function* () {
              const running = yield* handle.isRunning.pipe(
                Effect.catch(() => Effect.succeed(false)),
              );
              if (!running) return;
              // Tear down the full detached child process group cleanly.
              yield* Effect.sync(() => {
                signalProcessGroup(Number(handle.pid), "SIGTERM");
              });
              yield* handle
                .kill({
                  killSignal: "SIGTERM",
                  forceKillAfter: Duration.millis(timeoutMs),
                })
                .pipe(Effect.ignore);
              const stillRunning = yield* handle.isRunning.pipe(
                Effect.catch(() => Effect.succeed(false)),
              );
              if (stillRunning) {
                yield* Effect.sync(() => {
                  signalProcessGroup(Number(handle.pid), "SIGKILL");
                });
              }
            }),
        ).pipe(
          Effect.map((handle) => ({
            label,
            pid: Number(handle.pid),
            waitExit: handle.exitCode.pipe(
              Effect.map((code) => Number(code)),
              Effect.mapError(
                (error) =>
                  new ProcessFailedError({
                    program,
                    exitCode: 1,
                    message: `${label} terminated unexpectedly: ${error.message}`,
                  }),
              ),
            ),
          })),
        );
      };

      const acquireDirectoryLock = (
        directoryPath: string,
        options: FileLockOptions = {},
      ): Effect.Effect<void, LockError | LocalRuntimeError, Scope> =>
        Effect.gen(function* () {
          const normalized = path.resolve(directoryPath);
          yield* fs
            .makeDirectory(normalized, { recursive: true, mode: 0o700 })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_MKDIR_FAILED",
                    message: `Failed to prepare lock directory ${normalized}: ${error.message}`,
                  }),
              ),
            );
          yield* withFileLock(normalized, options);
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
