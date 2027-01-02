#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { changedFiles, normalizePath } from "./planner.mjs";

/**
 * @typedef {{
 *   readonly id: "factories" | "migrations" | "agents" | "lockfile";
 *   readonly label: string;
 *   readonly command: readonly string[];
 *   readonly repairCommand: string;
 *   readonly matchedFiles: readonly string[];
 * }} GeneratedCheck
 */

/**
 * @param {string} filePath
 * @returns {boolean}
 */
const triggersFactoryCheck = (filePath) =>
  /(?:^|\/)schema(?:\.internal)?\.ts$/u.test(filePath) ||
  /^packages\/domains\/[^/]+\/src\/testing\.ts$/u.test(filePath) ||
  filePath === "packages/db/src/control.ts" ||
  filePath === "packages/db/src/tenant.ts" ||
  filePath === "packages/tooling/lint/sync-factories.ts";

/**
 * @param {string} filePath
 * @returns {boolean}
 */
const triggersMigrationsCheck = (filePath) =>
  /^packages\/domains\/[^/]+\/src\/(?:schema(?:\.internal)?\.ts|triggers\.postgres\.sql)$/u.test(
    filePath,
  ) ||
  /^drizzle\.(?:control|tenant)\.config\.ts$/u.test(filePath) ||
  filePath.startsWith("packages/db/migrations/") ||
  filePath === "scripts/generate-migrations.ts" ||
  filePath === "scripts/triggers.ts";

/**
 * @param {string} filePath
 * @returns {boolean}
 */
const triggersAgentsCheck = (filePath) =>
  filePath.startsWith("packages/application/src/features/") ||
  filePath === "packages/application/src/platform/contract.ts" ||
  filePath === "packages/application/src/api.ts" ||
  filePath === "packages/application/src/operations.ts" ||
  filePath === "packages/application/src/resources.ts" ||
  filePath === "packages/application/src/platform/protocols.ts" ||
  filePath === "packages/application/src/platform/policy.ts" ||
  filePath === "packages/application/src/platform/operation.ts" ||
  /^packages\/domains\/[^/]+\/src\/(?:api|contracts)\.ts$/u.test(filePath) ||
  filePath === "scripts/generate-agent-instructions.ts" ||
  filePath === "scripts/operation-examples.ts" ||
  filePath.startsWith("docs/generated/") ||
  filePath === ".agents/skills/project-operations/SKILL.md";

/**
 * @param {string} filePath
 * @returns {boolean}
 */
const triggersLockfileCheck = (filePath) =>
  filePath === "package.json" ||
  filePath.endsWith("/package.json") ||
  filePath === "pnpm-workspace.yaml" ||
  filePath === "pnpm-lock.yaml";

/**
 * Select generated-artefact drift checks relevant to the provided changed files.
 * @param {readonly string[]} files
 * @returns {GeneratedCheck[]}
 */
export function selectGeneratedChecks(files) {
  const normalized = [...new Set(files.map(normalizePath))].sort();
  /** @type {GeneratedCheck[]} */
  const checks = [];

  const factoryFiles = normalized.filter(triggersFactoryCheck);
  if (factoryFiles.length > 0) {
    checks.push({
      id: "factories",
      label: "Test factory registry sync",
      command: ["pnpm", "exec", "tsx", "packages/tooling/lint/sync-factories.ts"],
      repairCommand: "pnpm factories:sync",
      matchedFiles: factoryFiles,
    });
  }

  const migrationFiles = normalized.filter(triggersMigrationsCheck);
  if (migrationFiles.length > 0) {
    checks.push({
      id: "migrations",
      label: "Migrations match the schema",
      command: ["pnpm", "db:check"],
      repairCommand: "pnpm db:generate",
      matchedFiles: migrationFiles,
    });
  }

  const agentFiles = normalized.filter(triggersAgentsCheck);
  if (agentFiles.length > 0) {
    checks.push({
      id: "agents",
      label: "Agent operations reference drift",
      command: ["pnpm", "agents:check"],
      repairCommand: "pnpm exec tsx scripts/generate-agent-instructions.ts",
      matchedFiles: agentFiles,
    });
  }

  const lockfileFiles = normalized.filter(triggersLockfileCheck);
  if (lockfileFiles.length > 0) {
    checks.push({
      id: "lockfile",
      label: "pnpm-lock.yaml sync",
      command: [
        "pnpm",
        "install",
        "--frozen-lockfile",
        "--lockfile-only",
        "--ignore-scripts",
      ],
      repairCommand: "pnpm install",
      matchedFiles: lockfileFiles,
    });
  }

  return checks;
}

/**
 * Run selected generated-artefact checks and collect failures with repair commands.
 * @param {{
 *   readonly root: string;
 *   readonly files: readonly string[];
 *   readonly runner?: (command: readonly string[], cwd: string) => { readonly status: number; readonly output: string };
 * }} options
 * @returns {{ readonly checks: readonly GeneratedCheck[]; readonly failures: ReadonlyArray<{ readonly check: GeneratedCheck; readonly status: number; readonly output: string }> }}
 */
export function runGeneratedChecks({ root, files, runner }) {
  const checks = selectGeneratedChecks(files);
  /** @type {Array<{ readonly check: GeneratedCheck; readonly status: number; readonly output: string }>} */
  const failures = [];

  const execCommand =
    runner ??
    ((command, cwd) => {
      const [executable, ...args] = command;
      const result = spawnSync(executable, args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return {
        status: result.status ?? 1,
        output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
      };
    });

  for (const check of checks) {
    const outcome = execCommand(check.command, root);
    if (outcome.status !== 0) {
      failures.push({
        check,
        status: outcome.status,
        output: outcome.output,
      });
    }
  }

  return { checks, failures };
}

/** @param {readonly string[]} argv */
function parseGeneratedCliArgs(argv) {
  let base = process.env.VERIFY_BASE_REF ?? "origin/main";
  let json = false;
  let dryRun = false;
  /** @type {string[]} */
  const explicitFiles = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--base" && argv[index + 1]) {
      base = argv[++index];
    } else if (arg === "--files") {
      while (index + 1 < argv.length && !argv[index + 1].startsWith("--")) {
        explicitFiles.push(argv[++index]);
      }
    } else {
      process.stderr.write(`Unknown option: ${arg}\n`);
      process.exit(1);
    }
  }
  return { base, json, dryRun, explicitFiles };
}

/**
 * @param {readonly string[]} files
 * @param {readonly GeneratedCheck[]} checks
 * @param {boolean} json
 */
function reportDryRun(files, checks, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify({ files, checks }, null, 2)}\n`);
    return;
  }
  if (checks.length === 0) {
    process.stdout.write("No generated-artefact checks triggered.\n");
    return;
  }
  for (const check of checks) {
    process.stdout.write(
      `[would run] ${check.label}: ${check.command.join(" ")} (repair: ${check.repairCommand})\n`,
    );
  }
}

/**
 * @param {ReturnType<typeof runGeneratedChecks>} result
 * @param {boolean} json
 */
function reportGeneratedResult(result, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (result.checks.length === 0) {
    process.stdout.write(
      "Generated artefact gate: no relevant inputs changed, skipping.\n",
    );
    return;
  }
  if (result.failures.length === 0) {
    process.stdout.write(
      `Generated artefact gate passed (${result.checks.map((c) => c.id).join(", ")}).\n`,
    );
    return;
  }
  process.stderr.write("Generated artefact drift detected:\n");
  for (const failure of result.failures) {
    process.stderr.write(`\n  - ${failure.check.label} (${failure.check.id})\n`);
    process.stderr.write(
      `    Triggered by: ${failure.check.matchedFiles.join(", ")}\n`,
    );
    if (failure.output) {
      process.stderr.write(
        `    Output: ${failure.output.split("\n").slice(0, 8).join("\n            ")}\n`,
      );
    }
    process.stderr.write(
      `    Repair command: ${failure.check.repairCommand}\n`,
    );
  }
}

/**
 * @param {readonly string[]} argv
 */
function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const { base, json, dryRun, explicitFiles } = parseGeneratedCliArgs(argv);
  const files =
    explicitFiles.length > 0 ? explicitFiles : changedFiles(root, base).files;

  if (dryRun) {
    reportDryRun(files, selectGeneratedChecks(files), json);
    process.exit(0);
  }

  const result = runGeneratedChecks({ root, files });
  reportGeneratedResult(result, json);
  process.exit(result.failures.length > 0 ? 1 : 0);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
