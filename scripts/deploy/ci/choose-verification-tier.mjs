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
 * @typedef {{
 *   readonly repository?: { readonly full_name?: string };
 *   readonly pull_request?: {
 *     readonly head?: { readonly ref?: string; readonly sha?: string; readonly repo?: { readonly full_name?: string } };
 *     readonly base?: { readonly ref?: string; readonly sha?: string; readonly repo?: { readonly full_name?: string } };
 *   };
 * }} PromotionEventPayload
 */

/**
 * @param {PromotionEventPayload | null | undefined} eventPayload
 * @param {string | undefined} repo
 */
function hasCanonicalPromotionRefs(eventPayload, repo) {
  const pr = eventPayload?.pull_request;
  if (!repo || eventPayload?.repository?.full_name !== repo || !pr) {
    return false;
  }
  return (
    pr.head?.repo?.full_name === repo &&
    pr.base?.repo?.full_name === repo &&
    pr.head.ref === "staging" &&
    pr.base.ref === "main"
  );
}

/**
 * Reuse on pull_request is allowed ONLY for the canonical staging -> main
 * promotion inside the same repository with both commits in checkout history.
 * @param {{
 *   readonly eventPayload: PromotionEventPayload | null | undefined;
 *   readonly repo: string | undefined;
 *   readonly sha: string | undefined;
 *   readonly checkoutSha: string;
 *   readonly isAncestor: (ancestor: string, head: string) => boolean;
 * }} params
 * @returns {boolean}
 */
export function trustedPromotion({
  eventPayload,
  repo,
  sha,
  checkoutSha,
  isAncestor,
}) {
  if (!hasCanonicalPromotionRefs(eventPayload, repo)) return false;
  if (!usableSha(sha) || checkoutSha !== sha) return false;
  const headSha = eventPayload?.pull_request?.head?.sha;
  const baseSha = eventPayload?.pull_request?.base?.sha;
  if (!usableSha(headSha) || !usableSha(baseSha)) return false;
  return (
    isAncestor(headSha ?? "", checkoutSha) &&
    isAncestor(baseSha ?? "", checkoutSha)
  );
}

/**
 * @param {{
 *   readonly tier: "pr" | "merge" | "full";
 *   readonly effectiveTier: "pr" | "merge" | "full";
 *   readonly runFull?: boolean;
 *   readonly runMerge?: boolean;
 *   readonly runPr?: boolean;
 *   readonly docsOnly?: boolean;
 *   readonly evidenceReused?: boolean;
 *   readonly evidenceRunId?: string;
 *   readonly shouldRunChecks?: boolean;
 *   readonly baseRef?: string;
 *   readonly selection?: string;
 *   readonly affectedPackages?: string;
 *   readonly notes: string[];
 * }} params
 */
function buildDecisionOutput(params) {
  return {
    tier: params.tier,
    effective_tier: params.effectiveTier,
    run_full: String(params.runFull ?? false),
    run_merge: String(params.runMerge ?? false),
    run_pr: String(params.runPr ?? false),
    docs_only: String(params.docsOnly ?? false),
    evidence_reused: String(params.evidenceReused ?? false),
    evidence_run_id: params.evidenceRunId ?? "",
    should_run_checks: String(params.shouldRunChecks ?? false),
    base_ref: params.baseRef ?? "",
    selection: params.selection ?? "full",
    affected_packages: params.affectedPackages ?? "",
    notes: params.notes,
  };
}

/**
 * @param {{
 *   readonly plan: import("../../verify-lib/planner.mjs").VerificationPlan | null;
 *   readonly prBaseSha: string;
 * }} input
 */
function resolvePrTierDecision({ plan, prBaseSha }) {
  const docsOnly = Boolean(plan?.docsOnly);
  const affectedPackages = (plan?.packages ?? []).map((pkg) => pkg.name);
  const note = docsOnly
    ? "pr tier: docs-only changes detected; skipping heavy checks"
    : `pr tier: ${plan?.selection ?? "full"} checks since ${prBaseSha || "origin/main"}`;
  return buildDecisionOutput({
    tier: "pr",
    effectiveTier: "pr",
    runPr: !docsOnly,
    docsOnly,
    shouldRunChecks: !docsOnly,
    baseRef: prBaseSha,
    selection: plan?.selection ?? "full",
    affectedPackages: affectedPackages.join(","),
    notes: [note],
  });
}

/**
 * @param {{
 *   readonly beforeSha: string;
 *   readonly beforeShaReachable: boolean;
 *   readonly plan: import("../../verify-lib/planner.mjs").VerificationPlan | null;
 * }} input
 * @returns {string | null}
 */
function mergeEscalationReason({ beforeSha, beforeShaReachable, plan }) {
  if (!usableSha(beforeSha)) {
    return `no usable previous commit SHA (${beforeSha || "empty"})`;
  }
  if (!beforeShaReachable) {
    return `previous tip ${beforeSha} is not in local git history`;
  }
  if (!plan || plan.selection !== "affected") {
    return plan?.fallbackReasons?.length
      ? plan.fallbackReasons.join("; ")
      : "planner selected full verification";
  }
  return null;
}

/**
 * @param {{
 *   readonly beforeSha: string;
 *   readonly beforeShaReachable: boolean;
 *   readonly plan: import("../../verify-lib/planner.mjs").VerificationPlan | null;
 *   readonly runId: string;
 * }} input
 */
function resolveMergeTierDecision({
  beforeSha,
  beforeShaReachable,
  plan,
  runId,
}) {
  const escalationReason = mergeEscalationReason({
    beforeSha,
    beforeShaReachable,
    plan,
  });
  if (escalationReason) {
    return buildDecisionOutput({
      tier: "merge",
      effectiveTier: "full",
      runFull: true,
      evidenceRunId: runId,
      shouldRunChecks: true,
      baseRef: beforeSha,
      selection: "full",
      notes: [`merge tier escalated to full: ${escalationReason}`],
    });
  }

  if (plan?.docsOnly) {
    return buildDecisionOutput({
      tier: "merge",
      effectiveTier: "merge",
      docsOnly: true,
      baseRef: beforeSha,
      selection: "affected",
      notes: ["merge tier: docs-only changes detected; skipping heavy suites"],
    });
  }

  const affectedPackages = (plan?.packages ?? []).map((pkg) => pkg.name);
  return buildDecisionOutput({
    tier: "merge",
    effectiveTier: "merge",
    runMerge: true,
    evidenceRunId: runId,
    shouldRunChecks: true,
    baseRef: beforeSha,
    selection: "affected",
    affectedPackages: affectedPackages.join(","),
    notes: [
      `merge tier: affected packages since ${beforeSha}: ${affectedPackages.join(", ") || "(none)"}`,
    ],
  });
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
export function resolveTierDecision(input) {
  const tier = chooseTier({
    event: input.event,
    requestedTier: input.requestedTier ?? "",
  });
  const runId = input.runId ?? "";

  if (input.callerFoundNoEvidence) {
    return buildDecisionOutput({
      tier,
      effectiveTier: "full",
      runFull: true,
      evidenceRunId: runId,
      shouldRunChecks: true,
      selection: "full",
      notes: [
        "caller_found_no_evidence=true: skipped duplicate evidence lookup; running full tier",
      ],
    });
  }

  const evidence = input.evidence;
  if ((tier !== "pr" || input.promotion) && evidence?.reuse) {
    return buildDecisionOutput({
      tier,
      effectiveTier: tier,
      evidenceReused: true,
      evidenceRunId: String(evidence.runId ?? ""),
      selection: "affected",
      notes: [
        `reusing full-tier evidence from ${evidence.workflow} run ${evidence.runId}`,
      ],
    });
  }

  if (tier === "pr") {
    return resolvePrTierDecision({
      plan: input.plan ?? null,
      prBaseSha: input.prBaseSha ?? "",
    });
  }
  if (tier === "merge") {
    return resolveMergeTierDecision({
      beforeSha: input.beforeSha ?? "",
      beforeShaReachable: Boolean(input.beforeShaReachable),
      plan: input.plan ?? null,
      runId,
    });
  }

  return buildDecisionOutput({
    tier: "full",
    effectiveTier: "full",
    runFull: true,
    evidenceRunId: runId,
    shouldRunChecks: true,
    selection: "full",
    notes: ["full tier: running complete verification matrix"],
  });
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
    return trustedPromotion({
      eventPayload,
      repo: process.env.GITHUB_REPOSITORY,
      sha: process.env.GITHUB_SHA,
      checkoutSha,
      isAncestor: (ancestor, head) =>
        gitAgrees(["merge-base", "--is-ancestor", ancestor, head]),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `::warning::Promotion check failed (${message}); running the usual checks\n`,
    );
    return false;
  }
}

/**
 * @param {{ readonly baseTier: "pr" | "merge" | "full"; readonly promotion: boolean; readonly callerFoundNoEvidence: boolean; readonly repo: string; readonly runId: string }} ctx
 */
function lookupTierEvidence(ctx) {
  if (ctx.callerFoundNoEvidence || (ctx.baseTier === "pr" && !ctx.promotion) || !ctx.repo) {
    return null;
  }
  try {
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    return lookupEvidence({ repo: ctx.repo, tree, runId: ctx.runId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `::warning::Evidence lookup failed (${message}); continuing with selected tier\n`,
    );
    return null;
  }
}

/**
 * @param {{
 *   readonly baseTier: "pr" | "merge" | "full";
 *   readonly prBaseSha: string;
 *   readonly beforeSha: string;
 *   readonly beforeShaReachable: boolean;
 *   readonly skipPlan: boolean;
 * }} ctx
 */
function buildTierPlan(ctx) {
  if (ctx.skipPlan) return null;
  if (ctx.baseTier === "pr") {
    return createPlan(
      root,
      usableSha(ctx.prBaseSha) ? ctx.prBaseSha : "origin/main",
    );
  }
  if (ctx.baseTier === "merge" && ctx.beforeShaReachable) {
    return createPlan(root, ctx.beforeSha);
  }
  return null;
}

/**
 * @param {ReturnType<typeof resolveTierDecision>} decision
 */
function writeTierOutputs(decision) {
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

  const evidence = lookupTierEvidence({
    baseTier,
    promotion,
    callerFoundNoEvidence,
    repo,
    runId,
  });
  const beforeShaReachable =
    baseTier === "merge" &&
    usableSha(beforeSha) &&
    gitAgrees(["cat-file", "-e", `${beforeSha}^{commit}`]);
  const plan = buildTierPlan({
    baseTier,
    prBaseSha,
    beforeSha,
    beforeShaReachable,
    skipPlan: Boolean(evidence?.reuse || callerFoundNoEvidence),
  });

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
  writeTierOutputs(decision);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main();
}
