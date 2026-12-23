#!/usr/bin/env node
/**
 * Resolve the verification tier (`pr`, `merge`, `full`) and outputs for
 * `.github/workflows/quality.yml`.
 *
 * Tiers:
 *   pr     pull_request: fast static + unit/web + build checks (skips docs-only)
 *   merge  push to staging/main: escalates to full on global/unbounded changes;
 *          reuses existing full-tier tree evidence when available
 *   full   schedule, workflow_dispatch, workflow_call: complete matrix including
 *          real Node Postgres integration suite
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPlan } from "../../verify-lib/planner.mjs";
import { lookupEvidence } from "./find-tree-evidence.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * @param {{ readonly event: string; readonly requestedTier?: string }} options
 * @returns {"pr" | "merge" | "full"}
 */
export function chooseTier({ event, requestedTier = "" }) {
  if (requestedTier === "full" || requestedTier === "merge") {
    return requestedTier;
  }
  if (event === "pull_request") return "pr";
  if (event === "push") return "merge";
  return "full";
}

/**
 * @param {string | undefined | null} sha
 * @returns {boolean}
 */
export function usableSha(sha) {
  return (
    typeof sha === "string" &&
    /^[0-9a-f]{40}$/u.test(sha) &&
    !/^0+$/u.test(sha)
  );
}

/**
 * Reuse on pull_request is allowed ONLY for the canonical staging -> main
 * promotion inside the same repository with both commits in checkout history.
 * @param {{
 *   readonly repository?: { readonly full_name?: string };
 *   readonly pull_request?: {
 *     readonly head?: { readonly ref?: string; readonly sha?: string; readonly repo?: { readonly full_name?: string } };
 *     readonly base?: { readonly ref?: string; readonly sha?: string; readonly repo?: { readonly full_name?: string } };
 *   };
 * } | null | undefined} eventPayload
 * @param {string | undefined} repo
 * @param {string | undefined} sha
 * @param {string} checkoutSha
 * @param {(ancestor: string, head: string) => boolean} isAncestor
 * @returns {boolean}
 */
export function trustedPromotion(
  eventPayload,
  repo,
  sha,
  checkoutSha,
  isAncestor,
) {
  const pr = eventPayload?.pull_request;
  return Boolean(
    repo &&
      eventPayload?.repository?.full_name === repo &&
      pr?.head?.repo?.full_name === repo &&
      pr?.base?.repo?.full_name === repo &&
      pr.head.ref === "staging" &&
      pr.base.ref === "main" &&
      usableSha(sha) &&
      checkoutSha === sha &&
      usableSha(pr.head.sha) &&
      usableSha(pr.base.sha) &&
      isAncestor(pr.head.sha ?? "", checkoutSha) &&
      isAncestor(pr.base.sha ?? "", checkoutSha),
  );
}

/**
 * Pure tier decision function combining event tier, planner output, and
 * full-tier tree evidence.
 * @param {{
 *   readonly event: string;
 *   readonly requestedTier?: string;
 *   readonly callerFoundNoEvidence?: boolean;
 *   readonly prBaseSha?: string;
 *   readonly beforeSha?: string;
 *   readonly beforeShaReachable?: boolean;
 *   readonly plan?: import("../../verify-lib/planner.mjs").VerificationPlan | null;
 *   readonly evidence?: import("./find-tree-evidence.mjs").EvidenceResult | null;
 *   readonly runId?: string;
 *   readonly promotion?: boolean;
 * }} input
 */
export function resolveTierDecision({
  event,
  requestedTier = "",
  callerFoundNoEvidence = false,
  prBaseSha = "",
  beforeSha = "",
  beforeShaReachable = false,
  plan = null,
  evidence = null,
  runId = "",
  promotion = false,
}) {
  const tier = chooseTier({ event, requestedTier });
  /** @type {string[]} */
  const notes = [];

  const canReuseEvidence =
    !callerFoundNoEvidence && (tier !== "pr" || promotion);
  if (canReuseEvidence && evidence?.reuse) {
    notes.push(
      `reusing full-tier evidence from ${evidence.workflow} run ${evidence.runId}`,
    );
    return {
      tier,
      effective_tier: tier,
      run_full: "false",
      run_merge: "false",
      run_pr: "false",
      docs_only: "false",
      evidence_reused: "true",
      evidence_run_id: String(evidence.runId ?? ""),
      should_run_checks: "false",
      base_ref: "",
      selection: "affected",
      affected_packages: "",
      notes,
    };
  }

  if (callerFoundNoEvidence) {
    notes.push(
      "caller_found_no_evidence=true: skipped duplicate evidence lookup; running full tier",
    );
    return {
      tier,
      effective_tier: "full",
      run_full: "true",
      run_merge: "false",
      run_pr: "false",
      docs_only: "false",
      evidence_reused: "false",
      evidence_run_id: runId,
      should_run_checks: "true",
      base_ref: "",
      selection: "full",
      affected_packages: "",
      notes,
    };
  }

  if (tier === "pr") {
    const docsOnly = Boolean(plan?.docsOnly);
    const affectedPackages = (plan?.packages ?? []).map((pkg) => pkg.name);
    notes.push(
      docsOnly
        ? "pr tier: docs-only changes detected; skipping heavy checks"
        : `pr tier: ${plan?.selection ?? "full"} checks since ${prBaseSha || "origin/main"}`,
    );
    return {
      tier,
      effective_tier: "pr",
      run_full: "false",
      run_merge: "false",
      run_pr: String(!docsOnly),
      docs_only: String(docsOnly),
      evidence_reused: "false",
      evidence_run_id: "",
      should_run_checks: String(!docsOnly),
      base_ref: prBaseSha,
      selection: plan?.selection ?? "full",
      affected_packages: affectedPackages.join(","),
      notes,
    };
  }

  if (tier === "merge") {
    let escalate = !usableSha(beforeSha);
    let escalationReason = escalate
      ? `no usable previous commit SHA (${beforeSha || "empty"})`
      : "";

    if (!escalate && !beforeShaReachable) {
      escalate = true;
      escalationReason = `previous tip ${beforeSha} is not in local git history`;
    }

    if (!escalate && (!plan || plan.selection !== "affected")) {
      escalate = true;
      escalationReason = plan?.fallbackReasons?.length
        ? plan.fallbackReasons.join("; ")
        : "planner selected full verification";
    }

    if (escalate) {
      notes.push(`merge tier escalated to full: ${escalationReason}`);
      return {
        tier,
        effective_tier: "full",
        run_full: "true",
        run_merge: "false",
        run_pr: "false",
        docs_only: "false",
        evidence_reused: "false",
        evidence_run_id: runId,
        should_run_checks: "true",
        base_ref: beforeSha,
        selection: "full",
        affected_packages: "",
        notes,
      };
    }

    const docsOnly = Boolean(plan?.docsOnly);
    const affectedPackages = (plan?.packages ?? []).map((pkg) => pkg.name);
    if (docsOnly) {
      notes.push("merge tier: docs-only changes detected; skipping heavy suites");
      return {
        tier,
        effective_tier: "merge",
        run_full: "false",
        run_merge: "false",
        run_pr: "false",
        docs_only: "true",
        evidence_reused: "false",
        evidence_run_id: "",
        should_run_checks: "false",
        base_ref: beforeSha,
        selection: "affected",
        affected_packages: "",
        notes,
      };
    }

    notes.push(
      `merge tier: affected packages since ${beforeSha}: ${affectedPackages.join(", ") || "(none)"}`,
    );
    return {
      tier,
      effective_tier: "merge",
      run_full: "false",
      run_merge: "true",
      run_pr: "false",
      docs_only: "false",
      evidence_reused: "false",
      evidence_run_id: runId,
      should_run_checks: "true",
      base_ref: beforeSha,
      selection: "affected",
      affected_packages: affectedPackages.join(","),
      notes,
    };
  }

  notes.push("full tier: running complete verification matrix");
  return {
    tier: "full",
    effective_tier: "full",
    run_full: "true",
    run_merge: "false",
    run_pr: "false",
    docs_only: "false",
    evidence_reused: "false",
    evidence_run_id: runId,
    should_run_checks: "true",
    base_ref: "",
    selection: "full",
    affected_packages: "",
    notes,
  };
}

/**
 * Whether git answers yes to a question. What it says about a failure goes to the log.
 * @param {readonly string[]} args
 */
const gitAgrees = (args) =>
  spawnSync("git", args, { cwd: root, stdio: ["ignore", "ignore", "inherit"] })
    .status === 0;

function readTrustedPromotion() {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request") return false;
  if (!process.env.GITHUB_EVENT_PATH) return false;
  try {
    const eventPayload = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const checkoutSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    return trustedPromotion(
      eventPayload,
      process.env.GITHUB_REPOSITORY,
      process.env.GITHUB_SHA,
      checkoutSha,
      (ancestor, head) =>
        gitAgrees(["merge-base", "--is-ancestor", ancestor, head]),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `::warning::Promotion check failed (${message}); running the usual checks\n`,
    );
    return false;
  }
}

function main() {
  const event = process.env.GITHUB_EVENT_NAME ?? "";
  const requestedTier = process.env.REQUESTED_TIER ?? "";
  const callerFoundNoEvidence =
    process.env.CALLER_FOUND_NO_EVIDENCE === "true";
  const prBaseSha = process.env.PR_BASE_SHA ?? "";
  const beforeSha = process.env.PUSH_BEFORE_SHA ?? "";
  const runId = process.env.GITHUB_RUN_ID ?? "";
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const promotion = readTrustedPromotion();
  const baseTier = chooseTier({ event, requestedTier });

  /** @type {import("./find-tree-evidence.mjs").EvidenceResult | null} */
  let evidence = null;
  if (!callerFoundNoEvidence && (baseTier !== "pr" || promotion) && repo) {
    try {
      const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      evidence = lookupEvidence({ repo, tree, runId });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(
        `::warning::Evidence lookup failed (${message}); continuing with selected tier\n`,
      );
    }
  }

  const beforeShaReachable =
    baseTier === "merge" &&
    usableSha(beforeSha) &&
    gitAgrees(["cat-file", "-e", `${beforeSha}^{commit}`]);

  /** @type {import("../../verify-lib/planner.mjs").VerificationPlan | null} */
  let plan = null;
  if (!evidence?.reuse && !callerFoundNoEvidence) {
    if (baseTier === "pr") {
      plan = createPlan(root, usableSha(prBaseSha) ? prBaseSha : "origin/main");
    } else if (baseTier === "merge" && beforeShaReachable) {
      plan = createPlan(root, beforeSha);
    }
  }

  const decision = resolveTierDecision({
    event,
    requestedTier,
    callerFoundNoEvidence,
    prBaseSha,
    beforeSha,
    beforeShaReachable,
    plan,
    evidence,
    runId,
    promotion,
  });

  const { notes, ...outputs } = decision;
  const outputLines = Object.entries(outputs).map(
    ([key, value]) => `${key}=${value}`,
  );
  process.stdout.write(
    `${outputLines.join("\n")}\n${notes.map((note) => `  ${note}`).join("\n")}\n`,
  );

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputLines.join("\n")}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const escalated =
      outputs.tier !== outputs.effective_tier
        ? ` (escalated to ${outputs.effective_tier})`
        : "";
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Verification tier: ${outputs.tier}${escalated}\n\n${notes.map((note) => `- ${note}`).join("\n")}\n`,
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main();
}
