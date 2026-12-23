#!/usr/bin/env node
/**
 * Determine whether the current git tree (or a docs-equivalent tree) already
 * has a completed, successful full-tier verification run in GitHub Actions.
 *
 * Usage:
 *   find-tree-evidence.mjs --repo OWNER/REPO [--tree TREE_SHA]
 *     [--run-id CURRENT_RUN_ID] [--workflow-file .github/workflows/quality.yml]
 *     [--lookback-days 7] [--max-candidates 40] [--caller-found-no-evidence]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { documentationOnly } from "../../verify-lib/planner.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const FULL_TIER_JOB_IDS = [
  "static",
  "unit",
  "mutation",
  "build",
  "integration",
];

export const EVIDENCE_WORKFLOWS = ["quality.yml", "release.yml"];

/**
 * @typedef {{
 *   readonly name?: string;
 *   readonly strategy?: {
 *     readonly matrix?: Record<string, string[]>;
 *   };
 * }} ParsedWorkflowJob
 */

/**
 * @typedef {{
 *   readonly jobs: Record<string, ParsedWorkflowJob>;
 * }} ParsedWorkflow
 */

/**
 * @param {string} raw
 * @returns {string}
 */
function stripQuotes(raw) {
  const trimmed = raw.trim();
  const quoted = /^(['"])(.*)\1$/u.exec(trimmed);
  if (quoted) return quoted[2];
  return trimmed.replace(/\s+#.*$/u, "").trim();
}

/**
 * Minimal zero-dependency YAML parser for workflow `jobs.<id>.name` and
 * `jobs.<id>.strategy.matrix.<key>` arrays.
 * @param {string} workflowSource
 * @returns {ParsedWorkflow}
 */
export function parseWorkflowJobs(workflowSource) {
  /** @type {Record<string, { name?: string; strategy?: { matrix?: Record<string, string[]> } }>} */
  const jobs = {};
  const lines = workflowSource.split(/\r?\n/u);
  let inJobs = false;
  let currentJobId = "";
  let inStrategy = false;
  let inMatrix = false;
  let currentMatrixKey = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      inJobs = /^jobs\s*:/u.test(trimmed);
      currentJobId = "";
      inStrategy = false;
      inMatrix = false;
      currentMatrixKey = "";
      continue;
    }

    if (!inJobs) continue;

    if (indent === 2) {
      const jobMatch = /^([A-Za-z0-9_-]+)\s*:/u.exec(trimmed);
      currentJobId = jobMatch ? jobMatch[1] : "";
      inStrategy = false;
      inMatrix = false;
      currentMatrixKey = "";
      if (currentJobId && !jobs[currentJobId]) {
        jobs[currentJobId] = {};
      }
      continue;
    }

    if (!currentJobId) continue;

    if (indent === 4) {
      inMatrix = false;
      currentMatrixKey = "";
      const nameMatch = /^name\s*:\s*(.+)$/u.exec(trimmed);
      if (nameMatch) {
        jobs[currentJobId].name = stripQuotes(nameMatch[1]);
        inStrategy = false;
        continue;
      }
      inStrategy = /^strategy\s*:/u.test(trimmed);
      continue;
    }

    if (indent === 6 && inStrategy) {
      currentMatrixKey = "";
      inMatrix = /^matrix\s*:/u.test(trimmed);
      if (inMatrix) {
        jobs[currentJobId].strategy ??= {};
        jobs[currentJobId].strategy.matrix ??= {};
      }
      continue;
    }

    if (indent === 8 && inStrategy && inMatrix) {
      const inlineMatch = /^([A-Za-z0-9_-]+)\s*:\s*\[([^\]]*)\]/u.exec(trimmed);
      if (inlineMatch) {
        const key = inlineMatch[1];
        const values = inlineMatch[2]
          .split(",")
          .map((item) => stripQuotes(item))
          .filter((item) => item.length > 0);
        jobs[currentJobId].strategy ??= {};
        jobs[currentJobId].strategy.matrix ??= {};
        jobs[currentJobId].strategy.matrix[key] = values;
        currentMatrixKey = "";
        continue;
      }
      const blockMatch = /^([A-Za-z0-9_-]+)\s*:\s*$/u.exec(trimmed);
      if (blockMatch) {
        currentMatrixKey = blockMatch[1];
        jobs[currentJobId].strategy ??= {};
        jobs[currentJobId].strategy.matrix ??= {};
        jobs[currentJobId].strategy.matrix[currentMatrixKey] = [];
        continue;
      }
    }

    if (indent >= 10 && inStrategy && inMatrix && currentMatrixKey) {
      const itemMatch = /^-\s*(.+)$/u.exec(trimmed);
      if (itemMatch) {
        const value = stripQuotes(itemMatch[1]);
        if (value.length > 0) {
          jobs[currentJobId].strategy?.matrix?.[currentMatrixKey]?.push(value);
        }
      }
    }
  }

  return { jobs };
}

/**
 * Expand required full-tier job names from the quality workflow definition.
 * @param {string} workflowSource
 * @param {(source: string) => ParsedWorkflow} [parse]
 * @param {readonly string[]} [jobIds]
 * @returns {string[]}
 */
export function requiredJobNames(
  workflowSource,
  parse = parseWorkflowJobs,
  jobIds = FULL_TIER_JOB_IDS,
) {
  const workflow = parse(workflowSource);
  /** @type {string[]} */
  const names = [];
  for (const id of jobIds) {
    const job = workflow.jobs?.[id];
    if (!job?.name) {
      throw new Error(`Workflow has no named full-tier job: ${id}`);
    }
    const matrix = job.strategy?.matrix;
    const matrixKeys = matrix ? Object.keys(matrix) : [];
    if (matrixKeys.length === 0) {
      names.push(job.name);
      continue;
    }

    let expanded = [job.name];
    for (const key of matrixKeys) {
      const values = matrix?.[key];
      if (!Array.isArray(values) || values.length === 0) continue;
      const placeholder = `\${{ matrix.${key} }}`;
      if (!job.name.includes(placeholder)) {
        throw new Error(
          `Matrix job ${id} must include ${placeholder} in its job name`,
        );
      }
      expanded = expanded.flatMap((template) =>
        values.map((value) => template.replace(placeholder, String(value))),
      );
    }
    names.push(...expanded);
  }
  return names;
}

/**
 * A reusable workflow's jobs are named "<caller job name> / <job name>".
 * @param {string} jobName
 * @param {string} required
 * @returns {boolean}
 */
const matchesJobName = (jobName, required) =>
  jobName === required || jobName.endsWith(` / ${required}`);

/**
 * Check that every required full-tier job concluded `success`.
 * @param {ReadonlyArray<{ readonly name: string; readonly status: string; readonly conclusion: string | null }>} jobs
 * @param {readonly string[]} required
 * @returns {boolean}
 */
export function qualifies(jobs, required) {
  if (required.length === 0) return false;
  /** @type {Map<string, { readonly name: string; readonly status: string; readonly conclusion: string | null }>} */
  const latest = new Map();
  for (const job of jobs) {
    latest.set(job.name, job);
  }
  const latestJobs = [...latest.values()];
  return required.every((name) =>
    latestJobs.some(
      (job) =>
        matchesJobName(job.name, name) &&
        job.status === "completed" &&
        job.conclusion === "success",
    ),
  );
}

/**
 * Compute a SHA-256 verification key over every non-documentation git tree entry.
 * Directory (`tree`) entries are omitted because directory hashes change when
 * documentation children change; blobs and submodule commits carry content.
 * @param {{ readonly truncated?: boolean; readonly tree?: ReadonlyArray<{ readonly mode: string; readonly type: string; readonly sha: string; readonly path: string }> } | null | undefined} listing
 * @param {(filePath: string) => boolean} [isDocumentation]
 * @returns {string | null}
 */
export function verificationKey(listing, isDocumentation = documentationOnly) {
  if (!listing || listing.truncated || !Array.isArray(listing.tree)) return null;
  const lines = listing.tree
    .filter((entry) => entry.type !== "tree" && !isDocumentation(entry.path))
    .map((entry) => `${entry.mode} ${entry.type} ${entry.sha}\t${entry.path}`)
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * Compute exact git tree SHA and docs-only-stripped verification key for HEAD
 * (or a given ref) directly from local git state.
 * @param {string} repoRoot
 * @param {string} [ref]
 * @param {(filePath: string) => boolean} [isDocumentation]
 * @returns {{ readonly tree: string; readonly key: string }}
 */
export function computeLocalTreeEvidenceKeys(
  repoRoot,
  ref = "HEAD",
  isDocumentation = documentationOnly,
) {
  const tree = execFileSync("git", ["rev-parse", `${ref}^{tree}`], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const rawTree = execFileSync("git", ["ls-tree", "-r", "-z", ref], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  /** @type {Array<{ readonly mode: string; readonly type: string; readonly sha: string; readonly path: string }>} */
  const entries = [];
  for (const record of rawTree.split("\0")) {
    if (!record) continue;
    const tabIndex = record.indexOf("\t");
    if (tabIndex < 0) continue;
    const header = record.slice(0, tabIndex).trim();
    const entryPath = record.slice(tabIndex + 1);
    const [mode, type, sha] = header.split(/\s+/u);
    if (mode && type && sha && entryPath) {
      entries.push({ mode, type, sha, path: entryPath });
    }
  }
  const key = verificationKey({ truncated: false, tree: entries }, isDocumentation);
  if (!key) {
    throw new Error(`Failed to compute verification key for ${ref}`);
  }
  return { tree, key };
}

/**
 * @typedef {{
 *   readonly id: number | string;
 *   readonly head_sha: string;
 *   readonly created_at?: string;
 *   readonly conclusion?: string | null;
 *   readonly event?: string;
 *   readonly head_commit?: { readonly tree_id?: string };
 *   readonly head_repository?: { readonly full_name?: string };
 *   readonly repository?: { readonly full_name?: string };
 * }} WorkflowRunRecord
 */

/**
 * @typedef {{
 *   readonly reuse: boolean;
 *   readonly skippedLookup?: boolean;
 *   readonly runId?: number | string;
 *   readonly headSha?: string;
 *   readonly workflow?: string;
 *   readonly matchedBy?: "tree" | "verification";
 * }} EvidenceResult
 */

/**
 * Return true when a GitHub API error represents HTTP 404 (e.g. a workflow file
 * not yet registered on a fork or new branch).
 * @param {object | string | number | boolean | null | undefined} error
 * @returns {boolean}
 */
function isNotFoundError(error) {
  if (!error || typeof error !== "object") return false;
  const status =
    "status" in error
      ? error.status
      : "statusCode" in error
        ? error.statusCode
        : undefined;
  if (status === 404) return true;
  /** @type {string[]} */
  const parts = [];
  if ("message" in error && typeof error.message === "string") {
    parts.push(error.message);
  }
  if ("stderr" in error && error.stderr != null) {
    parts.push(String(error.stderr));
  }
  const combined = parts.join("\n");
  return (
    /\bHTTP 404\b/iu.test(combined) ||
    /\b404\b.*Not Found/iu.test(combined) ||
    /Not Found.*\(HTTP 404\)/iu.test(combined)
  );
}

/**
 * Search completed workflow runs for full-tier evidence matching the exact tree
 * SHA or docs-only-stripped verification key.
 * @param {{
 *   readonly repo: string;
 *   readonly tree: string;
 *   readonly runId?: string;
 *   readonly required: readonly string[];
 *   readonly now?: number;
 *   readonly lookbackDays?: number;
 *   readonly maxCandidates?: number;
 *   readonly maxListings?: number;
 *   readonly callerFoundNoEvidence?: boolean;
 *   readonly api: (path: string) => Record<string, never> | {
 *     readonly workflow_runs?: readonly WorkflowRunRecord[];
 *     readonly jobs?: ReadonlyArray<{ readonly name: string; readonly status: string; readonly conclusion: string | null }>;
 *     readonly tree?: { readonly sha?: string } | ReadonlyArray<{ readonly mode: string; readonly type: string; readonly sha: string; readonly path: string }>;
 *     readonly truncated?: boolean;
 *   };
 *   readonly workflows?: readonly string[];
 *   readonly isDocumentation?: ((filePath: string) => boolean) | null;
 * }} options
 * @returns {EvidenceResult}
 */
export function findEvidence({
  repo,
  tree,
  runId = "",
  required,
  now = Date.now(),
  lookbackDays = 7,
  maxCandidates = 40,
  maxListings = 8,
  callerFoundNoEvidence = false,
  api,
  workflows = EVIDENCE_WORKFLOWS,
  isDocumentation = documentationOnly,
}) {
  if (callerFoundNoEvidence) {
    return { reuse: false, skippedLookup: true };
  }

  const since = new Date(now - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10);

  /** @type {Map<string, string | undefined>} */
  const trees = new Map();
  /** @type {Map<string, string | null>} */
  const keys = new Map();
  /** @type {Map<string, ReadonlyArray<{ readonly name: string; readonly status: string; readonly conclusion: string | null }>>} */
  const jobListings = new Map();

  /**
   * @param {string} treeSha
   * @returns {string | null}
   */
  const keyOf = (treeSha) => {
    if (!isDocumentation) return null;
    if (!keys.has(treeSha)) {
      if (keys.size >= maxListings) return null;
      const listing = api(`repos/${repo}/git/trees/${treeSha}?recursive=1`);
      const treeEntries =
        "tree" in listing && Array.isArray(listing.tree)
          ? listing.tree
          : undefined;
      const truncated = "truncated" in listing ? listing.truncated : undefined;
      keys.set(
        treeSha,
        verificationKey({ truncated, tree: treeEntries }, isDocumentation),
      );
    }
    return keys.get(treeSha) ?? null;
  };

  /**
   * @param {WorkflowRunRecord} run
   */
  const jobsOf = (run) => {
    const path = `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`;
    if (!jobListings.has(path)) {
      const response = api(path);
      const jobs = "jobs" in response && Array.isArray(response.jobs) ? response.jobs : [];
      jobListings.set(path, jobs);
    }
    return jobListings.get(path) ?? [];
  };

  /**
   * @param {WorkflowRunRecord} run
   * @returns {string | undefined}
   */
  const treeOf = (run) => {
    if (!trees.has(run.head_sha)) {
      let resolvedTree = run.head_commit?.tree_id;
      if (!resolvedTree) {
        const commitResponse = api(`repos/${repo}/git/commits/${run.head_sha}`);
        if (
          "tree" in commitResponse &&
          commitResponse.tree &&
          !Array.isArray(commitResponse.tree)
        ) {
          resolvedTree = commitResponse.tree.sha;
        }
      }
      trees.set(run.head_sha, resolvedTree);
    }
    return trees.get(run.head_sha);
  };

  /** @type {Array<{ readonly run: WorkflowRunRecord; readonly workflow: string }>} */
  const candidates = [];
  for (const workflow of workflows) {
    let response;
    try {
      response = api(
        `repos/${repo}/actions/workflows/${workflow}/runs?status=completed&created=%3E%3D${since}&per_page=100`,
      );
    } catch (error) {
      if (isNotFoundError(error && typeof error === "object" ? error : String(error))) {
        continue;
      }
      throw error;
    }
    const runs =
      "workflow_runs" in response && Array.isArray(response.workflow_runs)
        ? response.workflow_runs
        : [];
    for (const run of runs.slice(0, maxCandidates)) {
      if (String(run.id) === String(runId)) continue;
      if (
        run.head_repository?.full_name !== repo ||
        run.repository?.full_name !== repo
      ) {
        continue;
      }
      // Pull request runs execute PR-tier checks only. Release runs may still
      // carry passing inline full-tier jobs even if a later deploy step failed.
      if (
        workflow === "quality.yml" &&
        (run.conclusion !== "success" || run.event === "pull_request")
      ) {
        continue;
      }
      candidates.push({ run, workflow });
    }
  }

  candidates.sort((left, right) =>
    String(right.run.created_at ?? "").localeCompare(
      String(left.run.created_at ?? ""),
    ),
  );

  for (const { run, workflow } of candidates) {
    const candidateTree = treeOf(run);
    if (candidateTree === tree) {
      if (qualifies(jobsOf(run), required)) {
        return {
          reuse: true,
          runId: run.id,
          headSha: run.head_sha,
          workflow,
          matchedBy: "tree",
        };
      }
      continue;
    }
    if (!isDocumentation || !candidateTree) continue;
    if (!qualifies(jobsOf(run), required)) continue;
    const currentKey = keyOf(tree);
    if (currentKey && keyOf(candidateTree) === currentKey) {
      return {
        reuse: true,
        runId: run.id,
        headSha: run.head_sha,
        workflow,
        matchedBy: "verification",
      };
    }
  }

  return { reuse: false };
}

/**
 * @param {string} path
 */
export function ghApi(path) {
  return JSON.parse(
    execFileSync("gh", ["api", path], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 32 * 1024 * 1024,
    }),
  );
}

/**
 * High-level lookup entrypoint using the checked-in quality workflow definition.
 * @param {{
 *   readonly repo: string;
 *   readonly tree: string;
 *   readonly runId?: string;
 *   readonly workflowFile?: string;
 *   readonly lookbackDays?: number;
 *   readonly maxCandidates?: number;
 *   readonly callerFoundNoEvidence?: boolean;
 *   readonly api?: typeof ghApi;
 *   readonly isDocumentation?: ((filePath: string) => boolean) | null;
 * }} options
 * @returns {EvidenceResult}
 */
export function lookupEvidence(options) {
  if (options.callerFoundNoEvidence) {
    return { reuse: false, skippedLookup: true };
  }
  const workflowFile =
    options.workflowFile ?? resolve(root, ".github/workflows/quality.yml");
  const required = requiredJobNames(readFileSync(workflowFile, "utf8"));
  return findEvidence({
    repo: options.repo,
    tree: options.tree,
    runId: options.runId,
    required,
    lookbackDays: options.lookbackDays,
    maxCandidates: options.maxCandidates,
    callerFoundNoEvidence: options.callerFoundNoEvidence,
    api: options.api ?? ghApi,
    isDocumentation: options.isDocumentation ?? documentationOnly,
  });
}

/**
 * @param {readonly string[]} argv
 */
function main(argv) {
  const options = {
    repo: process.env.GITHUB_REPOSITORY ?? "",
    tree: "",
    runId: process.env.GITHUB_RUN_ID ?? "",
    workflowFile: resolve(root, ".github/workflows/quality.yml"),
    lookbackDays: 7,
    maxCandidates: 40,
    callerFoundNoEvidence:
      process.env.CALLER_FOUND_NO_EVIDENCE === "true",
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--caller-found-no-evidence") {
      options.callerFoundNoEvidence = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) {
      throw new Error(`Missing value for ${flag}`);
    }
    index += 1;
    if (flag === "--repo") options.repo = value;
    else if (flag === "--tree") options.tree = value;
    else if (flag === "--run-id") options.runId = value;
    else if (flag === "--workflow-file") options.workflowFile = value;
    else if (flag === "--lookback-days") options.lookbackDays = Number(value);
    else if (flag === "--max-candidates") options.maxCandidates = Number(value);
    else throw new Error(`Unknown option: ${flag}`);
  }

  let localKey = "";
  if (!options.tree) {
    const local = computeLocalTreeEvidenceKeys(root, "HEAD");
    options.tree = local.tree;
    localKey = local.key;
  }

  if (!/^[\w.-]+\/[\w.-]+$/u.test(options.repo)) {
    throw new Error("--repo OWNER/REPO is required");
  }
  if (!/^[0-9a-f]{40}$/u.test(options.tree)) {
    throw new Error("--tree must be a full 40-character git tree SHA");
  }

  /** @type {EvidenceResult} */
  let result = { reuse: false };
  try {
    result = lookupEvidence(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `::warning::Tree evidence lookup failed, running full suite: ${message}\n`,
    );
  }

  if (result.skippedLookup) {
    process.stdout.write(
      `Caller already checked evidence for tree ${options.tree}; skipping duplicate lookup.\n`,
    );
  } else if (result.reuse) {
    const detail =
      result.matchedBy === "tree"
        ? `identical tree ${options.tree}`
        : `tree differs from ${options.tree} only in documentation`;
    process.stdout.write(
      `Reusing full-tier evidence from ${result.workflow} run ${result.runId} (commit ${result.headSha}, ${detail}).\n`,
    );
  } else {
    process.stdout.write(
      `No passing full-tier run found for tree ${options.tree}; full verification is required.\n`,
    );
  }

  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `reuse=${result.reuse}`,
      `evidence_run_id=${result.runId ?? ""}`,
      `evidence_workflow=${result.workflow ?? ""}`,
      `matched_by=${result.matchedBy ?? ""}`,
      `tree_sha=${options.tree}`,
      `verification_key=${localKey}`,
    ];
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
