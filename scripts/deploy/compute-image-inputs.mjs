#!/usr/bin/env node
/**
 * Compute a deterministic, content-addressed Docker image input hash
 * (`image-inputs-v2`) from git tree entries covering `Dockerfile`, lockfile,
 * root workspace config, and transitive workspace packages for a target.
 *
 * Non-runtime documentation and test files are excluded so docs-only or
 * test-only edits reuse existing container images without rebuilding.
 *
 * Usage:
 *   node scripts/deploy/compute-image-inputs.mjs [--target api|worker|all] [--ref HEAD] [--json]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  documentationOnly,
  isTestFile,
  normalizePath,
  parseWorkspacePatterns,
  workspaceMatches,
} from "../verify-lib/planner.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const IMAGE_INPUTS_SCHEMA_VERSION = "image-inputs-v2";

export const VALID_TARGETS = ["api", "worker", "all"];

const ROOT_IMAGE_FILES = new Set([
  ".dockerignore",
  "Dockerfile",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "project.config.ts",
  "drizzle.control.config.ts",
  "drizzle.tenant.config.ts",
  "scripts/migrate.ts",
  "scripts/postgres-connections.ts",
  "scripts/postgres-migrations.ts",
]);

const TARGET_ROOT_PACKAGES = {
  api: [
    "@tx-agent-kit/api",
    "@tx-agent-kit/web",
    "@tx-agent-kit/db",
    "@tx-agent-kit/local-runtime",
  ],
  worker: [
    "@tx-agent-kit/worker",
    "@tx-agent-kit/db",
    "@tx-agent-kit/local-runtime",
  ],
  all: [
    "@tx-agent-kit/api",
    "@tx-agent-kit/worker",
    "@tx-agent-kit/web",
    "@tx-agent-kit/mcp",
    "@tx-agent-kit/db",
    "@tx-agent-kit/local-runtime",
  ],
};

/**
 * @typedef {{
 *   readonly mode: string;
 *   readonly type: string;
 *   readonly sha: string;
 *   readonly path: string;
 * }} GitTreeEntry
 */

/**
 * @typedef {{
 *   readonly name: string;
 *   readonly path: string;
 *   readonly dependencies: readonly string[];
 * }} ImageWorkspacePackage
 */

/**
 * @typedef {{
 *   readonly schemaVersion: "image-inputs-v2";
 *   readonly target: "api" | "worker" | "all";
 *   readonly hash: string;
 *   readonly shortHash: string;
 *   readonly imageTag: string;
 *   readonly packages: readonly string[];
 *   readonly fileCount: number;
 *   readonly files: readonly string[];
 * }} ImageInputsResult
 */

/**
 * Read all blob entries from a git tree at `ref`.
 * @param {string} repoRoot
 * @param {string} [ref]
 * @returns {GitTreeEntry[]}
 */
export function readGitTreeEntries(repoRoot, ref = "HEAD") {
  const raw = execFileSync("git", ["ls-tree", "-r", "-z", ref], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  /** @type {GitTreeEntry[]} */
  const entries = [];
  for (const record of raw.split("\0")) {
    if (!record) continue;
    const tabIndex = record.indexOf("\t");
    if (tabIndex < 0) continue;
    const header = record.slice(0, tabIndex).trim();
    const entryPath = normalizePath(record.slice(tabIndex + 1));
    const [mode, type, sha] = header.split(/\s+/u);
    if (mode && type && sha && entryPath && type !== "tree") {
      entries.push({ mode, type, sha, path: entryPath });
    }
  }
  return entries;
}

/**
 * Read a file from a git commit/ref, falling back to working tree when `ref === "WORKTREE"`.
 * @param {string} repoRoot
 * @param {string} ref
 * @param {string} filePath
 * @returns {string}
 */
function readFileAtRef(repoRoot, ref, filePath) {
  if (ref === "WORKTREE") {
    return readFileSync(resolve(repoRoot, filePath), "utf8");
  }
  return execFileSync("git", ["show", `${ref}:${filePath}`], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

/**
 * Expand root target package names to all transitive workspace dependencies.
 * @param {readonly ImageWorkspacePackage[]} packages
 * @param {"api" | "worker" | "all"} target
 * @returns {ImageWorkspacePackage[]}
 */
export function resolveTransitivePackages(packages, target) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const roots = TARGET_ROOT_PACKAGES[target];
  if (!roots) {
    throw new Error(
      `Invalid target '${target}'; expected one of: ${VALID_TARGETS.join(", ")}`,
    );
  }
  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {string[]} */
  const queue = [];
  for (const name of roots) {
    if (byName.has(name) && !visited.has(name)) {
      visited.add(name);
      queue.push(name);
    }
  }
  while (queue.length > 0) {
    const currentName = queue.shift();
    if (!currentName) continue;
    const current = byName.get(currentName);
    if (!current) continue;
    for (const dep of current.dependencies) {
      if (byName.has(dep) && !visited.has(dep)) {
        visited.add(dep);
        queue.push(dep);
      }
    }
  }
  return [...visited]
    .map((name) => byName.get(name))
    .filter(
      /** @returns {pkg is ImageWorkspacePackage} */
      (pkg) => pkg !== undefined,
    )
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Pure content-addressed hash calculation over git tree entries and workspace graph.
 * @param {{
 *   readonly target?: "api" | "worker" | "all";
 *   readonly entries: readonly GitTreeEntry[];
 *   readonly packages: readonly ImageWorkspacePackage[];
 * }} input
 * @returns {ImageInputsResult}
 */
export function computeImageInputsFromTree({
  target = "all",
  entries,
  packages,
}) {
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(
      `Invalid target '${target}'; expected one of: ${VALID_TARGETS.join(", ")}`,
    );
  }

  const selectedPackages = resolveTransitivePackages(packages, target);
  const packagePrefixes = selectedPackages.map((pkg) => `${pkg.path}/`);

  const includedEntries = entries
    .filter((entry) => {
      const normalized = normalizePath(entry.path);
      if (documentationOnly(normalized)) return false;
      if (isTestFile(normalized)) return false;
      if (ROOT_IMAGE_FILES.has(normalized)) return true;
      if (normalized.startsWith("scripts/worktree/")) return true;
      if (normalized.startsWith("packages/db/migrations/postgres/")) return true;
      return packagePrefixes.some((prefix) => normalized.startsWith(prefix));
    })
    .sort((left, right) => left.path.localeCompare(right.path));

  const payloadLines = [
    IMAGE_INPUTS_SCHEMA_VERSION,
    `target:${target}`,
    ...includedEntries.map(
      (entry) => `${entry.mode} ${entry.type} ${entry.sha}\t${entry.path}`,
    ),
  ];

  const hash = createHash("sha256")
    .update(`${payloadLines.join("\n")}\n`)
    .digest("hex");
  const shortHash = hash.slice(0, 12);

  return {
    schemaVersion: IMAGE_INPUTS_SCHEMA_VERSION,
    target,
    hash,
    shortHash,
    imageTag: `img-${shortHash}`,
    packages: selectedPackages.map((pkg) => pkg.name),
    fileCount: includedEntries.length,
    files: includedEntries.map((entry) => entry.path),
  };
}

/**
 * Discover workspace manifests at a git ref and compute content-addressed image inputs.
 * @param {{
 *   readonly repoRoot?: string;
 *   readonly target?: "api" | "worker" | "all";
 *   readonly ref?: string;
 * }} [options]
 * @returns {ImageInputsResult}
 */
export function computeImageInputs(options = {}) {
  const repoRoot = options.repoRoot ?? root;
  const target = options.target ?? "all";
  const ref = options.ref ?? "HEAD";

  const entries = readGitTreeEntries(repoRoot, ref);
  const workspaceYaml = readFileAtRef(repoRoot, ref, "pnpm-workspace.yaml");
  const patterns = parseWorkspacePatterns(workspaceYaml);

  /** @type {ImageWorkspacePackage[]} */
  const packages = [];
  for (const entry of entries) {
    if (!entry.path.endsWith("/package.json")) continue;
    const pkgDir = normalizePath(dirname(entry.path));
    if (!workspaceMatches(pkgDir, patterns)) continue;
    /** @type {{ name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }} */
    const manifest = JSON.parse(readFileAtRef(repoRoot, ref, entry.path));
    if (typeof manifest.name !== "string" || manifest.name.length === 0) {
      continue;
    }
    const deps = [
      ...new Set(
        Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.optionalDependencies,
          ...manifest.peerDependencies,
        }),
      ),
    ].sort();
    packages.push({
      name: manifest.name,
      path: pkgDir,
      dependencies: deps,
    });
  }

  return computeImageInputsFromTree({ target, entries, packages });
}

/**
 * @param {readonly string[]} argv
 */
function main(argv) {
  /** @type {"api" | "worker" | "all"} */
  let target = "all";
  let ref = "HEAD";
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--target" && argv[index + 1]) {
      const value = argv[++index];
      if (value !== "api" && value !== "worker" && value !== "all") {
        throw new Error(`Invalid --target: ${value}`);
      }
      target = value;
    } else if (arg === "--ref" && argv[index + 1]) {
      ref = argv[++index];
    } else {
      throw new Error(
        `Unknown or incomplete option: ${arg}. Usage: compute-image-inputs.mjs [--target api|worker|all] [--ref HEAD] [--json]`,
      );
    }
  }

  const result = computeImageInputs({ repoRoot: root, target, ref });

  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `schema_version=${result.schemaVersion}\ntarget=${result.target}\nhash=${result.hash}\nshort_hash=${result.shortHash}\nimage_tag=${result.imageTag}\nfile_count=${result.fileCount}\n`,
    );
  }

  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `schema_version=${result.schemaVersion}`,
      `target=${result.target}`,
      `hash=${result.hash}`,
      `short_hash=${result.shortHash}`,
      `image_tag=${result.imageTag}`,
      `file_count=${result.fileCount}`,
    ];
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  process.stdout.on("error", (error) => {
    if (error && /** @type {NodeJS.ErrnoException} */ (error).code === "EPIPE") {
      process.exit(0);
    }
    throw error;
  });
  main(process.argv.slice(2));
}
