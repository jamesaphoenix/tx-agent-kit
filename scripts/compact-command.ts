import { spawn } from "node:child_process";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { constants } from "node:os";
import { causeCode } from "@tx-agent-kit/local-runtime";

export interface CommandResult {
  readonly ok: boolean;
  readonly label: string;
  readonly code: number;
  readonly durationMs: number;
  readonly log: string;
  readonly artifact: string;
}

function resolveExitCode(
  outcome: {
    readonly spawnError: boolean;
    readonly timedOut: boolean;
    readonly signalCode: number | undefined;
  },
  code: number | null,
  signal: NodeJS.Signals | null,
): number {
  if (outcome.spawnError) return 127;
  if (outcome.timedOut) return 124;
  if (outcome.signalCode !== undefined) return outcome.signalCode;
  if (code !== null) return code;
  return 128 + (signal ? (constants.signals[signal] ?? 1) : 1);
}

export async function runCompact(
  program: string,
  args: readonly string[],
  options: { cwd: string; label: string; timeoutMs?: number },
): Promise<CommandResult> {
  const directory = join(options.cwd, "state/commands");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  const log = join(directory, `${id}.log`);
  const artifact = join(directory, `${id}.json`);
  const handle = await open(log, "wx", 0o600);
  const start = Date.now();
  const outcome: {
    signalCode: number | undefined;
    timedOut: boolean;
    spawnError: boolean;
  } = {
    signalCode: undefined,
    timedOut: false,
    spawnError: false,
  };
  const child = spawn(program, [...args], {
    cwd: options.cwd,
    stdio: ["inherit", handle.fd, handle.fd],
    detached: true,
    shell: false,
    env: {
      ...process.env,
      ...(program === "pnpm" && process.env.npm_config_loglevel === "silent"
        ? { npm_config_loglevel: "info", npm_config_reporter: "append-only" }
        : {}),
    },
  });
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = (signal: NodeJS.Signals) => {
    outcome.signalCode ??= 128 + (constants.signals[signal] ?? 1);
    if (child.pid) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        // The command has just ended. macOS says EPERM for that, and Linux ESRCH.
        const code = causeCode(error);
        if (code !== "EPERM" && code !== "ESRCH") throw error;
      }
    }
    if (!force && signal !== "SIGKILL") {
      force = setTimeout(() => stop("SIGKILL"), 5000);
      force.unref();
    }
  };
  const interrupt = () => stop("SIGINT");
  const terminate = () => stop("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  const timeout = options.timeoutMs
    ? setTimeout(() => {
        outcome.timedOut = true;
        stop("SIGTERM");
      }, options.timeoutMs)
    : undefined;
  try {
    const code = await new Promise<number>((resolve) => {
      child.once("error", (error) => {
        outcome.spawnError = true;
        void handle.writeFile(`${error.message}\n`);
      });
      child.once("close", (exitCode, signal) =>
        resolve(resolveExitCode(outcome, exitCode, signal)),
      );
    });
    const result = {
      ok: code === 0,
      label: options.label,
      code,
      durationMs: Date.now() - start,
      log,
      artifact,
    };
    await writeFile(artifact, JSON.stringify(result, null, 2) + "\n", {
      mode: 0o600,
    });
    return result;
  } finally {
    if (timeout) clearTimeout(timeout);
    if (force) clearTimeout(force);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    await handle.close();
  }
}
