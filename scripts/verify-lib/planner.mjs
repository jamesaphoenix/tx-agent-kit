import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, matchesGlob, resolve } from "node:path";

/**
 * @typedef {{
 *   readonly name: string;
 *   readonly path: string;
 *   readonly scripts: Record<string, string>;
 *   readonly dependencies: string[];
 *   readonly testFiles: string[];
 *   readonly integrationFiles: string[];
 *   readonly buildFiles: string[];
 *   readonly nativeFiles: string[];
 *   readonly hermeticFiles: string[];
 * }} WorkspacePackage
 */

/**
 * @typedef {{
 *   readonly base: string;
 *   readonly mergeBase: string | null;
 *   readonly files: string[];
 *   readonly fallback: string | null;
 * }} ChangedFilesResult
 */

/**
 * @typedef {{
 *   readonly name: string;
 *   readonly path: string;
 *   readonly reasons: string[];
 *   readonly direct: boolean;
 *   readonly propagates: boolean;
 *   readonly testOnly: boolean;
 *   readonly testFiles: string[];
 *   readonly integrationFiles: string[];
 *   readonly buildFiles: string[];
 *   readonly nativeFiles: string[];
 *   readonly hermeticFiles: string[];
 * }} SelectedPackage
 */

/**
 * @typedef {{
 *   readonly schemaVersion: 1;
 *   readonly selection: "full" | "affected";
 *   readonly docsOnly: boolean;
 *   readonly base: string;
 *   readonly mergeBase: string | null;
 *   readonly changedFiles: string[];
 *   readonly fallbackReasons: string[];
 *   readonly ignored: Array<{ readonly file: string; readonly reason: string }>;
 *   readonly packages: SelectedPackage[];
 *   readonly rootTestFiles: string[];
 *   readonly hasIntegrationChanges: boolean;
 *   readonly hasWebChanges: boolean;
 *   readonly hasLintChanges: boolean;
 *   readonly hasNativeChanges: boolean;
 *   readonly hasHermeticChanges: boolean;
 * }} VerificationPlan
 */

/**
 * @param {readonly string[]} values
 * @returns {string[]}
 */
const sorted = (values) => [...new Set(values)].sort();

/**
 * @param {string} filePath
 * @returns {string}
 */
export function normalizePath(filePath) {
  return filePath.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

/**
 * @param {string} root
 * @param {readonly string[]} args
 * @returns {string}
 */
const runGit = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });

/**
 * @param {string} output
 * @returns {string[]}
 */
const parseNullDelimitedPaths = (output) =>
  output
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map(normalizePath);

/**
 * @param {string} rawLine
 * @returns {string | null}
 */
function parseYamlListItem(rawLine) {
  const itemMatch = /^\s*-\s*(.+)$/u.exec(rawLine);
  if (!itemMatch) return null;
  const raw = itemMatch[1].trim();
  const quotedMatch = /^(['"])(.*)\1(?:\s+#.*)?$/u.exec(raw);
  const value = quotedMatch
    ? quotedMatch[2]
    : raw.replace(/\s+#.*$/u, "").trim();
  return value.length > 0 ? value : null;
}

/**
 * Parse the `packages:` list from pnpm-workspace.yaml without external YAML deps.
 * @param {string} yamlText
 * @returns {string[]}
 */
export function parseWorkspacePatterns(yamlText) {
  /** @type {string[]} */
  const patterns = [];
  let inPackages = false;
  for (const rawLine of yamlText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/u.test(rawLine)) {
      if (inPackages) break;
      inPackages = /^packages\s*:/u.test(trimmed);
      continue;
    }
    const value = inPackages ? parseYamlListItem(rawLine) : null;
    if (value) patterns.push(value);
  }
  return patterns;
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isTestFile(filePath) {
  const normalized = normalizePath(filePath);
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(normalized);
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isIntegrationTestFile(filePath) {
  return /\.integration\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(
    normalizePath(filePath),
  );
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isBuildTestFile(filePath) {
  return /\.build\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(normalizePath(filePath));
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isNativeTestFile(filePath) {
  return /\.native\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(
    normalizePath(filePath),
  );
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isHermeticTestFile(filePath) {
  return /\.hermetic\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(
    normalizePath(filePath),
  );
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isSpecialTestFile(filePath) {
  const normalized = normalizePath(filePath);
  return /\.(?:integration|observability|build|native|hermetic|browser)\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(
    normalized,
  );
}

/**
 * Unit test files executed by `pnpm test` (`vitest.config.ts`: unit, lint, web).
 * Includes `*.test.*`, `*.spec.*`, `*.play.test.*`, and `*.story.test.*`.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isUnitTestFile(filePath) {
  return isTestFile(filePath) && !isSpecialTestFile(filePath);
}

/**
 * Returns true for local task-tracker state under `.tx/` that must never
 * influence verification scope or force a full-suite fallback.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isLocalToolState(filePath) {
  const normalized = normalizePath(filePath);
  return normalized === ".tx" || normalized.startsWith(".tx/");
}

/**
 * Returns true when a file is documentation-only and cannot affect runtime,
 * tests, builds, or generated contracts.
 * Ignores `*.md`, `docs/**` (except `docs/generated/**`), and `LICENSE`, while
 * always excluding `apps/web/**` so web markdown content is never skipped.
 * @param {string} filePath
 * @returns {boolean}
 */
export function documentationOnly(filePath) {
  const normalized = normalizePath(filePath);
  if (normalized.startsWith("docs/generated/")) return false;
  if (normalized.startsWith("apps/web/")) return false;
  if (normalized === ".agents/skills/project-operations/SKILL.md") {
    return false;
  }
  if (
    normalized === "LICENSE" ||
    normalized === "LICENSE.md" ||
    normalized === "LICENSE.txt"
  ) {
    return true;
  }
  if (normalized.startsWith("docs/")) return true;
  if (/\.mdx?$/iu.test(normalized)) return true;
  return false;
}

/**
 * Shared repository-level inputs whose changes must fail closed to `full`.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isGlobalInput(filePath) {
  const normalized = normalizePath(filePath);
  if (
    /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|\.oxlintrc\.json|vitest[^/]*\.config\.[^/]+|Dockerfile|docker-compose(?:\.[^/]+)?\.ya?ml|execution\.config\.json|observability\.config\.json|project\.config\.ts|\.node-version|\.nvmrc)$/u.test(
      normalized,
    )
  ) {
    return true;
  }
  if (normalized.startsWith("packages/tooling/lint/")) return true;
  if (normalized.startsWith(".github/")) return true;
  return false;
}

/**
 * @param {string} packageDir
 * @param {readonly string[]} patterns
 * @returns {boolean}
 */
export function workspaceMatches(packageDir, patterns) {
  const normalized = normalizePath(packageDir);
  const include = patterns.filter((pattern) => !pattern.startsWith("!"));
  const exclude = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  return (
    include.some((pattern) => matchesGlob(normalized, pattern)) &&
    !exclude.some((pattern) => matchesGlob(normalized, pattern))
  );
}

/**
 * Discover workspace packages dynamically from pnpm-workspace.yaml and git inventory.
 * @param {string} root
 * @returns {{ readonly packages: WorkspacePackage[]; readonly files: string[]; readonly patterns: string[] }}
 */
export function discoverWorkspace(root) {
  const workspaceYaml = readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8");
  const patterns = parseWorkspacePatterns(workspaceYaml);
  if (patterns.length === 0) {
    throw new Error(
      "Cannot determine pnpm workspace membership from pnpm-workspace.yaml",
    );
  }
  const files = sorted(
    parseNullDelimitedPaths(
      runGit(root, [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ]),
    ),
  ).filter((file) => existsSync(resolve(root, file)));

  /** @type {WorkspacePackage[]} */
  const packages = files
    .filter(
      (file) =>
        file.endsWith("/package.json") &&
        workspaceMatches(dirname(file), patterns),
    )
    .map((file) => {
      /** @type {{ name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }} */
      const manifest = JSON.parse(readFileSync(resolve(root, file), "utf8"));
      if (typeof manifest.name !== "string" || manifest.name.length === 0) {
        throw new Error(`Package has no name: ${file}`);
      }
      const pkgPath = normalizePath(dirname(file));
      const pkgFiles = files.filter((candidate) =>
        candidate.startsWith(`${pkgPath}/`),
      );
      return {
        name: manifest.name,
        path: pkgPath,
        scripts: manifest.scripts ?? {},
        dependencies: sorted(
          Object.keys({
            ...manifest.dependencies,
            ...manifest.devDependencies,
            ...manifest.peerDependencies,
            ...manifest.optionalDependencies,
          }),
        ),
        testFiles: pkgFiles.filter(isUnitTestFile),
        integrationFiles: pkgFiles.filter(isIntegrationTestFile),
        buildFiles: pkgFiles.filter(isBuildTestFile),
        nativeFiles: pkgFiles.filter(isNativeTestFile),
        hermeticFiles: pkgFiles.filter(isHermeticTestFile),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));

  if (new Set(packages.map((pkg) => pkg.name)).size !== packages.length) {
    throw new Error("Duplicate workspace package names");
  }
  return { packages, files, patterns };
}

/**
 * Collect changed files from merge-base..HEAD, staged, unstaged, and untracked
 * git state, preserving renames (as old + new paths) and deletions.
 * @param {string} root
 * @param {string} [base]
 * @returns {ChangedFilesResult}
 */
export function changedFiles(root, base = "origin/main") {
  const untracked = parseNullDelimitedPaths(
    runGit(root, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ).filter((file) => !isLocalToolState(file));
  try {
    const mergeBase = runGit(root, ["merge-base", "HEAD", base]).trim();
    const tracked = [
      ...parseNullDelimitedPaths(
        runGit(root, [
          "diff",
          "--name-only",
          "--no-renames",
          "-z",
          mergeBase,
          "HEAD",
          "--",
        ]),
      ),
      ...parseNullDelimitedPaths(
        runGit(root, ["diff", "--name-only", "--no-renames", "-z", "--cached", "--"]),
      ),
      ...parseNullDelimitedPaths(
        runGit(root, ["diff", "--name-only", "--no-renames", "-z", "--"]),
      ),
    ].filter((file) => !isLocalToolState(file));
    return {
      base,
      mergeBase,
      files: sorted([...tracked, ...untracked]),
      fallback: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      base,
      mergeBase: null,
      files: sorted(untracked),
      fallback: `No usable merge base for ${base} (${message.trim().split("\n").at(-1)}); failing closed to full suite`,
    };
  }
}

/**
 * @param {readonly WorkspacePackage[]} owners
 * @param {string} file
 */
function findOwningPackage(owners, file) {
  return owners.find(
    (pkg) => file === pkg.path || file.startsWith(`${pkg.path}/`),
  );
}

/**
 * @param {string} file
 * @param {readonly string[]} patterns
 */
function isExcludedByWorkspacePatterns(file, patterns) {
  return patterns
    .filter((pattern) => pattern.startsWith("!"))
    .some((pattern) => {
      const directory = normalizePath(pattern.slice(1).replace(/\/\*\*$/u, ""));
      return file === directory || file.startsWith(`${directory}/`);
    });
}

/**
 * @param {readonly WorkspacePackage[]} packages
 * @param {ReadonlySet<string>} propagatingPackages
 * @param {(name: string, reason: string) => void} addReason
 */
function expandTransitiveDependents(packages, propagatingPackages, addReason) {
  const active = new Set(propagatingPackages);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const pkg of packages) {
      if (active.has(pkg.name)) continue;
      const changedDep = pkg.dependencies.find((dep) => active.has(dep));
      if (!changedDep) continue;
      active.add(pkg.name);
      addReason(pkg.name, `Depends on changed package ${changedDep}`);
      expanded = true;
    }
  }
}

/**
 * @param {string} file
 * @param {readonly WorkspacePackage[]} owners
 * @param {readonly string[]} patterns
 * @returns {
 *   | { readonly kind: "ignored"; readonly reason: string }
 *   | { readonly kind: "global"; readonly owner: WorkspacePackage | undefined }
 *   | { readonly kind: "package"; readonly owner: WorkspacePackage; readonly propagates: boolean }
 *   | { readonly kind: "root-test" }
 *   | { readonly kind: "unknown" }
 * }
 */
function classifySingleFile(file, owners, patterns) {
  if (isLocalToolState(file)) {
    return { kind: "ignored", reason: "Local tool state" };
  }
  if (documentationOnly(file)) {
    return { kind: "ignored", reason: "Documentation only" };
  }
  const owner = findOwningPackage(owners, file);
  if (isGlobalInput(file)) return { kind: "global", owner };
  if (owner) {
    return { kind: "package", owner, propagates: !isTestFile(file) };
  }
  if (file.startsWith("scripts/") && isUnitTestFile(file)) {
    return { kind: "root-test" };
  }
  if (isExcludedByWorkspacePatterns(file, patterns)) {
    return { kind: "ignored", reason: "Excluded workspace path" };
  }
  return { kind: "unknown" };
}

/**
 * @param {{
 *   readonly rawFiles: readonly string[];
 *   readonly owners: readonly WorkspacePackage[];
 *   readonly patterns: readonly string[];
 *   readonly initialFallback: string | null;
 * }} params
 */
function classifyChangedFiles({ rawFiles, owners, patterns, initialFallback }) {
  /** @type {Map<string, string[]>} */
  const reasons = new Map();
  /** @type {Set<string>} */
  const directPackages = new Set();
  /** @type {Set<string>} */
  const propagatingPackages = new Set();
  /** @type {Set<string>} */
  const rootTestFiles = new Set();
  /** @type {string[]} */
  const fallbackReasons = initialFallback ? [initialFallback] : [];
  /** @type {Array<{ readonly file: string; readonly reason: string }>} */
  const ignored = [];

  /**
   * @param {string} name
   * @param {string} reason
   */
  const addReason = (name, reason) => {
    reasons.set(name, sorted([...(reasons.get(name) ?? []), reason]));
  };

  for (const rawFile of rawFiles) {
    const file = normalizePath(rawFile);
    const classification = classifySingleFile(file, owners, patterns);
    switch (classification.kind) {
      case "ignored":
        ignored.push({ file, reason: classification.reason });
        break;
      case "global":
        fallbackReasons.push(`Shared global input changed: ${file}`);
        if (classification.owner) {
          directPackages.add(classification.owner.name);
          addReason(classification.owner.name, `Changed ${file}`);
        }
        break;
      case "package":
        directPackages.add(classification.owner.name);
        addReason(classification.owner.name, `Changed ${file}`);
        if (classification.propagates) {
          propagatingPackages.add(classification.owner.name);
        }
        break;
      case "root-test":
        rootTestFiles.add(file);
        break;
      case "unknown":
        fallbackReasons.push(`Unknown check ownership: ${file}`);
        break;
    }
  }

  return {
    reasons,
    addReason,
    directPackages,
    propagatingPackages,
    rootTestFiles,
    fallbackReasons,
    ignored,
  };
}

/**
 * Pure affected-package selection function.
 * - Docs-only files are ignored.
 * - Global inputs and unknown-ownership files fail closed to `selection: "full"`.
 * - Test-only edits select ONLY the owning package (no transitive propagation).
 * - Non-test edits expand transitively across workspace dependents.
 * @param {{
 *   readonly packages: readonly WorkspacePackage[];
 *   readonly changes: ChangedFilesResult;
 *   readonly patterns?: readonly string[];
 * }} input
 * @returns {VerificationPlan}
 */
export function selectChecks({ packages, changes, patterns = [] }) {
  const owners = [...packages].sort(
    (left, right) => right.path.length - left.path.length,
  );
  const {
    reasons,
    addReason,
    directPackages,
    propagatingPackages,
    rootTestFiles,
    fallbackReasons,
    ignored,
  } = classifyChangedFiles({
    rawFiles: changes.files,
    owners,
    patterns,
    initialFallback: changes.fallback,
  });

  const full = fallbackReasons.length > 0;
  if (full) {
    for (const pkg of packages) {
      addReason(pkg.name, "Full suite fallback");
    }
  } else {
    expandTransitiveDependents(packages, propagatingPackages, addReason);
  }

  const selectedPackages = packages
    .filter((pkg) => reasons.has(pkg.name))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((pkg) => {
      const direct = directPackages.has(pkg.name);
      const propagates = propagatingPackages.has(pkg.name);
      return {
        name: pkg.name,
        path: pkg.path,
        reasons: reasons.get(pkg.name) ?? [],
        direct,
        propagates,
        testOnly: !full && direct && !propagates,
        testFiles: pkg.testFiles,
        integrationFiles: pkg.integrationFiles,
        buildFiles: pkg.buildFiles,
        nativeFiles: pkg.nativeFiles,
        hermeticFiles: pkg.hermeticFiles,
      };
    });

  const nonLocalFiles = changes.files.filter(
    (rawFile) => !isLocalToolState(rawFile),
  );
  const docsOnly =
    !full &&
    nonLocalFiles.length > 0 &&
    ignored.length === changes.files.length &&
    selectedPackages.length === 0 &&
    rootTestFiles.size === 0;

  return {
    schemaVersion: 1,
    selection: full ? "full" : "affected",
    docsOnly,
    base: changes.base,
    mergeBase: changes.mergeBase,
    changedFiles: changes.files.map(normalizePath),
    fallbackReasons: sorted(fallbackReasons),
    ignored,
    packages: selectedPackages,
    rootTestFiles: sorted([...rootTestFiles]),
    hasIntegrationChanges:
      full || selectedPackages.some((pkg) => pkg.integrationFiles.length > 0),
    hasWebChanges:
      full || selectedPackages.some((pkg) => pkg.name === "@tx-agent-kit/web"),
    hasLintChanges:
      full ||
      selectedPackages.some((pkg) => pkg.path === "packages/tooling/lint"),
    hasNativeChanges:
      full || selectedPackages.some((pkg) => pkg.nativeFiles.length > 0),
    hasHermeticChanges:
      full || selectedPackages.some((pkg) => pkg.hermeticFiles.length > 0),
  };
}

/**
 * Convenience entrypoint that discovers workspace manifests, reads git state,
 * and returns a complete verification plan.
 * @param {string} root
 * @param {string} [base]
 * @returns {VerificationPlan}
 */
export function createPlan(root, base = "origin/main") {
  const workspace = discoverWorkspace(root);
  return selectChecks({
    packages: workspace.packages,
    changes: changedFiles(root, base),
    patterns: workspace.patterns,
  });
}
