import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPlan } from "./planner.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let epipeGuardInstalled = false;

/**
 * Treat broken-pipe errors on stdout (e.g. `pnpm verify:plan | head`) as a
 * clean exit rather than an unhandled stream error with a stack trace.
 */
function installStdoutEpipeGuard() {
  if (epipeGuardInstalled) return;
  epipeGuardInstalled = true;
  process.stdout.on("error", (error) => {
    if (error && "code" in error && error.code === "EPIPE") {
      process.exit(0);
    }
    throw error;
  });
}

/**
 * @param {readonly string[]} argv
 * @returns {{ readonly command: "plan" | "fast" | "pr"; readonly base: string; readonly json: boolean }}
 */
export function parseVerifyArgs(argv) {
  const args = [...argv];
  const command = args.shift();
  if (command !== "plan" && command !== "fast" && command !== "pr") {
    throw new Error("Usage: scripts/verify plan|fast|pr [--base REF] [--json]");
  }
  let base = process.env.VERIFY_BASE_REF ?? "origin/main";
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--json") {
      json = true;
    } else if (
      arg === "--base" &&
      args[index + 1] &&
      !args[index + 1].startsWith("--")
    ) {
      base = args[++index];
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }
  return { command, base, json };
}

/**
 * @param {import("./planner.mjs").VerificationPlan} plan
 * @returns {Array<{ readonly executable: string; readonly args: string[] }>}
 */
function buildUnitSteps(plan) {
  if (plan.selection === "full") {
    return [{ executable: "pnpm", args: ["test"] }];
  }
  const testFiles = [
    ...new Set([
      ...plan.packages.flatMap((pkg) => pkg.testFiles),
      ...plan.rootTestFiles,
    ]),
  ].sort();
  if (testFiles.length === 0) return [];
  return [
    {
      executable: "pnpm",
      args: [
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.config.ts",
        ...testFiles,
      ],
    },
  ];
}

/**
 * @param {import("./planner.mjs").VerificationPlan} plan
 * @param {"fast" | "pr"} command
 * @returns {Array<{ readonly executable: string; readonly args: string[] }>}
 */
function buildLintSteps(plan, command) {
  if (plan.selection === "full" || command === "pr") {
    return [{ executable: "pnpm", args: ["lint"] }];
  }
  const lintPaths = [
    ...new Set([
      ...plan.packages.map((pkg) => pkg.path),
      ...(plan.rootTestFiles.length > 0 ? ["scripts"] : []),
    ]),
  ].sort();
  return [
    ...(lintPaths.length > 0
      ? [
          {
            executable: "pnpm",
            args: [
              "exec",
              "oxlint",
              "--config",
              ".oxlintrc.json",
              "--deny-warnings",
              ...lintPaths,
            ],
          },
        ]
      : []),
    { executable: "pnpm", args: ["lint:project"] },
  ];
}

/**
 * Build lane commands for a verification plan.
 * @param {import("./planner.mjs").VerificationPlan} plan
 * @param {"fast" | "pr"} command
 * @returns {{ readonly skipReason: string | null; readonly lanes: Array<{ readonly name: string; readonly steps: Array<{ readonly executable: string; readonly args: string[] }> }> }}
 */
export function buildVerifyLanes(plan, command) {
  if (plan.docsOnly) {
    return {
      skipReason:
        "Docs-only changes detected; skipping test, lint, and type-check lanes.",
      lanes: [],
    };
  }
  if (
    plan.selection === "affected" &&
    plan.packages.length === 0 &&
    plan.rootTestFiles.length === 0
  ) {
    return {
      skipReason: "No changed code or test files detected; nothing to verify.",
      lanes: [],
    };
  }

  const unitSteps = buildUnitSteps(plan);
  const lintSteps = buildLintSteps(plan, command);
  const typeSteps = [{ executable: "pnpm", args: ["type-check"] }];

  const lanes = [
    ...(unitSteps.length > 0 ? [{ name: "unit", steps: unitSteps }] : []),
    ...(lintSteps.length > 0 ? [{ name: "lint", steps: lintSteps }] : []),
    { name: "types", steps: typeSteps },
  ];

  return { skipReason: null, lanes };
}

/**
 * @param {NodeJS.ReadableStream} stream
 * @param {string} label
 * @param {NodeJS.WriteStream} target
 */
function prefixLines(stream, label, target) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    const lines = (pending + String(chunk)).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      target.write(`[${label}] ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (pending.length > 0) {
      target.write(`[${label}] ${pending}\n`);
    }
  });
}

/**
 * @param {string} executable
 * @param {readonly string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {string} label
 * @returns {Promise<void>}
 */
function runCommand(executable, args, env, label) {
  return new Promise((resolvePromise, reject) => {
    process.stdout.write(
      `\n${label ? `[${label}] ` : ""}verify: ${executable} ${args.join(" ")}\n`,
    );
    const child = spawn(executable, [...args], {
      cwd: root,
      env,
      stdio: label ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    if (label && child.stdout && child.stderr) {
      prefixLines(child.stdout, label, process.stdout);
      prefixLines(child.stderr, label, process.stderr);
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(
          new Error(
            `Check failed (${signal ?? code}): ${executable} ${args.join(" ")}`,
          ),
        );
      }
    });
  });
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<void>}
 */
export async function runCli(argv) {
  installStdoutEpipeGuard();
  const { command, base, json } = parseVerifyArgs(argv);
  const plan = createPlan(root, base);

  if (json || command === "plan") {
    await new Promise((resolvePromise, reject) => {
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`, (error) => {
        if (error) {
          if ("code" in error && error.code === "EPIPE") {
            resolvePromise(undefined);
            return;
          }
          reject(error);
        } else {
          resolvePromise(undefined);
        }
      });
    });
  }

  if (command === "plan") return;

  if (plan.fallbackReasons.length > 0) {
    process.stdout.write(
      `verify: selecting full suite:\n${plan.fallbackReasons.map((reason) => `  - ${reason}`).join("\n")}\n`,
    );
  }

  const { skipReason, lanes } = buildVerifyLanes(plan, command);
  if (skipReason) {
    process.stdout.write(`verify: ${skipReason}\n`);
    return;
  }

  /** @type {Record<string, string | undefined>} */
  const childEnv = {
    ...process.env,
    NODE_ENV: "test",
  };
  for (const secretKey of [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
  ]) {
    delete childEnv[secretKey];
  }

  if (command === "pr") {
    const outcomes = await Promise.allSettled(
      lanes.map(async (lane) => {
        for (const step of lane.steps) {
          await runCommand(step.executable, step.args, childEnv, lane.name);
        }
      }),
    );
    const failures = outcomes
      .filter(
        /** @returns {outcome is PromiseRejectedResult} */
        (outcome) => outcome.status === "rejected",
      )
      .map((outcome) =>
        outcome.reason instanceof Error
          ? outcome.reason.message
          : String(outcome.reason),
      );
    if (failures.length > 0) {
      throw new Error(failures.join("\n"));
    }
  } else {
    for (const lane of lanes) {
      for (const step of lane.steps) {
        await runCommand(step.executable, step.args, childEnv, "");
      }
    }
  }

  process.stdout.write(
    `\nAffected ${command} verification passed (${plan.selection}).\n`,
  );
}
