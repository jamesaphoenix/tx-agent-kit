import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { documentationOnly } from "../../verify-lib/planner.mjs";
import {
  computeImageInputsFromTree,
  IMAGE_INPUTS_SCHEMA_VERSION,
  resolveTransitivePackages,
} from "../compute-image-inputs.mjs";
import {
  chooseTier,
  resolveTierDecision,
  trustedPromotion,
  usableSha,
} from "./choose-verification-tier.mjs";
import {
  findEvidence,
  parseWorkflowJobs,
  qualifies,
  requiredJobNames,
  verificationKey,
} from "./find-tree-evidence.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TREE_1 = "1111111111111111111111111111111111111111";
const TREE_2 = "2222222222222222222222222222222222222222";
const REPO = "owner/tx-agent-kit";

describe("choose-verification-tier", () => {
  it("resolves pr, merge, and full tiers from event names and requested overrides", () => {
    expect(chooseTier({ event: "pull_request" })).toBe("pr");
    expect(chooseTier({ event: "push" })).toBe("merge");
    expect(chooseTier({ event: "schedule" })).toBe("full");
    expect(chooseTier({ event: "workflow_dispatch" })).toBe("full");
    expect(chooseTier({ event: "workflow_call" })).toBe("full");
    expect(
      chooseTier({ event: "workflow_dispatch", requestedTier: "merge" }),
    ).toBe("merge");
    expect(chooseTier({ event: "push", requestedTier: "full" })).toBe("full");
  });

  it("validates git SHAs properly", () => {
    expect(usableSha(SHA_A)).toBe(true);
    expect(usableSha("0000000000000000000000000000000000000000")).toBe(false);
    expect(usableSha("abc123")).toBe(false);
    expect(usableSha("")).toBe(false);
  });

  it("escalates merge tier to full on global changes or missing previous tip", () => {
    const escalatedMissingSha = resolveTierDecision({
      event: "push",
      beforeSha: "0000000000000000000000000000000000000000",
      runId: "9001",
    });
    expect(escalatedMissingSha.tier).toBe("merge");
    expect(escalatedMissingSha.effective_tier).toBe("full");
    expect(escalatedMissingSha.run_full).toBe("true");
    expect(escalatedMissingSha.run_merge).toBe("false");

    const escalatedGlobalChange = resolveTierDecision({
      event: "push",
      beforeSha: SHA_A,
      beforeShaReachable: true,
      runId: "9002",
      plan: {
        schemaVersion: 1,
        selection: "full",
        docsOnly: false,
        base: SHA_A,
        mergeBase: SHA_A,
        changedFiles: ["pnpm-lock.yaml"],
        fallbackReasons: ["Shared global input changed: pnpm-lock.yaml"],
        ignored: [],
        packages: [],
        rootTestFiles: [],
        hasIntegrationChanges: true,
        hasWebChanges: true,
        hasLintChanges: true,
        hasNativeChanges: true,
        hasHermeticChanges: true,
      },
    });
    expect(escalatedGlobalChange.effective_tier).toBe("full");
    expect(escalatedGlobalChange.run_full).toBe("true");
    expect(escalatedGlobalChange.should_run_checks).toBe("true");
  });

  it("skips heavy suites for docs-only PRs and reuses evidence on merge/full", () => {
    const docsPr = resolveTierDecision({
      event: "pull_request",
      prBaseSha: SHA_A,
      plan: {
        schemaVersion: 1,
        selection: "affected",
        docsOnly: true,
        base: SHA_A,
        mergeBase: SHA_A,
        changedFiles: ["README.md"],
        fallbackReasons: [],
        ignored: [{ file: "README.md", reason: "Documentation only" }],
        packages: [],
        rootTestFiles: [],
        hasIntegrationChanges: false,
        hasWebChanges: false,
        hasLintChanges: false,
        hasNativeChanges: false,
        hasHermeticChanges: false,
      },
    });
    expect(docsPr.docs_only).toBe("true");
    expect(docsPr.should_run_checks).toBe("false");
    expect(docsPr.run_pr).toBe("false");

    const reused = resolveTierDecision({
      event: "schedule",
      evidence: {
        reuse: true,
        runId: 7777,
        headSha: SHA_B,
        workflow: "quality.yml",
        matchedBy: "tree",
      },
    });
    expect(reused.evidence_reused).toBe("true");
    expect(reused.evidence_run_id).toBe("7777");
    expect(reused.should_run_checks).toBe("false");
    expect(reused.run_full).toBe("false");
  });

  it("forces full tier without reusing evidence when caller_found_no_evidence=true", () => {
    const forced = resolveTierDecision({
      event: "workflow_call",
      callerFoundNoEvidence: true,
      runId: "5555",
      evidence: {
        reuse: true,
        runId: 1234,
        workflow: "quality.yml",
      },
    });
    expect(forced.effective_tier).toBe("full");
    expect(forced.run_full).toBe("true");
    expect(forced.evidence_reused).toBe("false");
    expect(forced.should_run_checks).toBe("true");
    expect(forced.evidence_run_id).toBe("5555");
  });

  it("restricts PR evidence reuse strictly to trusted staging -> main promotions", () => {
    const promotionPayload = {
      repository: { full_name: REPO },
      pull_request: {
        head: { ref: "staging", sha: SHA_A, repo: { full_name: REPO } },
        base: { ref: "main", sha: SHA_B, repo: { full_name: REPO } },
      },
    };
    expect(
      trustedPromotion(promotionPayload, REPO, SHA_A, SHA_A, () => true),
    ).toBe(true);
    expect(
      trustedPromotion(
        {
          ...promotionPayload,
          pull_request: {
            ...promotionPayload.pull_request,
            head: {
              ref: "staging",
              sha: SHA_A,
              repo: { full_name: "fork/tx-agent-kit" },
            },
          },
        },
        REPO,
        SHA_A,
        SHA_A,
        () => true,
      ),
    ).toBe(false);
  });
});

describe("find-tree-evidence", () => {
  it("parses .github/workflows/quality.yml and expands full-tier required job names", () => {
    const workflowSource = readFileSync(
      join(repoRoot, ".github/workflows/quality.yml"),
      "utf8",
    );
    const parsed = parseWorkflowJobs(workflowSource);
    expect(parsed.jobs.integration?.name).toBe("Integration (postgres)");

    const required = requiredJobNames(workflowSource);
    expect(required).toEqual([
      "Static Checks",
      "Unit & Web Tests",
      "Mutation Tests",
      "Build & Docker Check",
      "Integration (postgres)",
    ]);
  });

  it("validates required job completeness including workflow_call prefixed job names", () => {
    const required = [
      "Static Checks",
      "Unit & Web Tests",
      "Build & Docker Check",
      "Integration (postgres)",
    ];
    expect(
      qualifies(
        [
          { name: "Static Checks", status: "completed", conclusion: "success" },
          { name: "Unit & Web Tests", status: "completed", conclusion: "success" },
          {
            name: "Build & Docker Check",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "Integration (postgres)",
            status: "completed",
            conclusion: "success",
          },
        ],
        required,
      ),
    ).toBe(true);

    // Reusable workflow prefix from release.yml -> quality.yml
    expect(
      qualifies(
        [
          {
            name: "Full Verification / Static Checks",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "Full Verification / Unit & Web Tests",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "Full Verification / Build & Docker Check",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "Full Verification / Integration (postgres)",
            status: "completed",
            conclusion: "success",
          },
        ],
        required,
      ),
    ).toBe(true);

    // Missing or skipped required job MUST fail qualification.
    expect(
      qualifies(
        [
          { name: "Static Checks", status: "completed", conclusion: "success" },
          { name: "Unit & Web Tests", status: "completed", conclusion: "success" },
          {
            name: "Build & Docker Check",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "Integration (postgres)",
            status: "completed",
            conclusion: "skipped",
          },
        ],
        required,
      ),
    ).toBe(false);
  });

  it("produces identical docs-only-stripped verification keys and detects non-doc changes", () => {
    const treeA = {
      truncated: false,
      tree: [
        { mode: "040000", type: "tree", sha: "dir1", path: "docs" },
        { mode: "100644", type: "blob", sha: "doc1", path: "README.md" },
        { mode: "100644", type: "blob", sha: "doc2", path: "docs/ARCHITECTURE.md" },
        { mode: "100644", type: "blob", sha: "lic1", path: "LICENSE" },
        { mode: "100644", type: "blob", sha: "gen1", path: "docs/generated/agent-operations.md" },
        { mode: "100644", type: "blob", sha: "code1", path: "apps/api/src/index.ts" },
      ],
    };
    const treeBDocsOnlyChanged = {
      truncated: false,
      tree: [
        { mode: "040000", type: "tree", sha: "dir2-changed", path: "docs" },
        { mode: "100644", type: "blob", sha: "doc1-changed", path: "README.md" },
        { mode: "100644", type: "blob", sha: "doc2-changed", path: "docs/ARCHITECTURE.md" },
        { mode: "100644", type: "blob", sha: "lic2-changed", path: "LICENSE" },
        { mode: "100644", type: "blob", sha: "gen1", path: "docs/generated/agent-operations.md" },
        { mode: "100644", type: "blob", sha: "code1", path: "apps/api/src/index.ts" },
      ],
    };
    const treeCGeneratedDocChanged = {
      truncated: false,
      tree: [
        { mode: "100644", type: "blob", sha: "doc1", path: "README.md" },
        { mode: "100644", type: "blob", sha: "gen2-changed", path: "docs/generated/agent-operations.md" },
        { mode: "100644", type: "blob", sha: "code1", path: "apps/api/src/index.ts" },
      ],
    };

    const keyA = verificationKey(treeA, documentationOnly);
    const keyB = verificationKey(treeBDocsOnlyChanged, documentationOnly);
    const keyC = verificationKey(treeCGeneratedDocChanged, documentationOnly);

    expect(keyA).toBeTruthy();
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(verificationKey({ truncated: true, tree: [] }, documentationOnly)).toBeNull();
  });

  it("reuses exact and docs-equivalent evidence, ignores PRs, and skips lookup on callerFoundNoEvidence", () => {
    const required = ["Static Checks", "Unit & Web Tests"];
    let apiCalls = 0;

    const skipped = findEvidence({
      repo: REPO,
      tree: TREE_1,
      required,
      callerFoundNoEvidence: true,
      api: () => {
        apiCalls += 1;
        return {};
      },
    });
    expect(skipped).toEqual({ reuse: false, skippedLookup: true });
    expect(apiCalls).toBe(0);

    const exactHit = findEvidence({
      repo: REPO,
      tree: TREE_1,
      required,
      api: (path) => {
        if (path.includes("/workflows/quality.yml/runs")) {
          return {
            workflow_runs: [
              // PR run must be ignored even if exact tree matches.
              {
                id: 101,
                head_sha: SHA_A,
                event: "pull_request",
                conclusion: "success",
                created_at: "2026-12-19T12:00:00Z",
                head_commit: { tree_id: TREE_1 },
                head_repository: { full_name: REPO },
                repository: { full_name: REPO },
              },
              {
                id: 102,
                head_sha: SHA_A,
                event: "schedule",
                conclusion: "success",
                created_at: "2026-12-19T11:00:00Z",
                head_commit: { tree_id: TREE_1 },
                head_repository: { full_name: REPO },
                repository: { full_name: REPO },
              },
            ],
          };
        }
        if (path.includes("/workflows/release.yml/runs")) {
          return { workflow_runs: [] };
        }
        if (path.includes("/runs/102/jobs")) {
          return {
            jobs: [
              { name: "Static Checks", status: "completed", conclusion: "success" },
              { name: "Unit & Web Tests", status: "completed", conclusion: "success" },
            ],
          };
        }
        return {};
      },
    });
    expect(exactHit).toEqual({
      reuse: true,
      runId: 102,
      headSha: SHA_A,
      workflow: "quality.yml",
      matchedBy: "tree",
    });

    // Docs-equivalent match across different tree SHAs.
    const docsEquivalentHit = findEvidence({
      repo: REPO,
      tree: TREE_2,
      required,
      isDocumentation: documentationOnly,
      api: (path) => {
        if (path.includes("/workflows/quality.yml/runs")) {
          return {
            workflow_runs: [
              {
                id: 202,
                head_sha: SHA_A,
                event: "push",
                conclusion: "success",
                created_at: "2026-12-19T10:00:00Z",
                head_commit: { tree_id: TREE_1 },
                head_repository: { full_name: REPO },
                repository: { full_name: REPO },
              },
            ],
          };
        }
        if (path.includes("/workflows/release.yml/runs")) {
          return { workflow_runs: [] };
        }
        if (path.includes("/runs/202/jobs")) {
          return {
            jobs: [
              { name: "Static Checks", status: "completed", conclusion: "success" },
              { name: "Unit & Web Tests", status: "completed", conclusion: "success" },
            ],
          };
        }
        if (path.includes(`/git/trees/${TREE_1}`)) {
          return {
            truncated: false,
            tree: [
              { mode: "100644", type: "blob", sha: "docA", path: "README.md" },
              { mode: "100644", type: "blob", sha: "src1", path: "apps/api/src/index.ts" },
            ],
          };
        }
        if (path.includes(`/git/trees/${TREE_2}`)) {
          return {
            truncated: false,
            tree: [
              { mode: "100644", type: "blob", sha: "docB", path: "README.md" },
              { mode: "100644", type: "blob", sha: "src1", path: "apps/api/src/index.ts" },
            ],
          };
        }
        return {};
      },
    });
    expect(docsEquivalentHit).toEqual({
      reuse: true,
      runId: 202,
      headSha: SHA_A,
      workflow: "quality.yml",
      matchedBy: "verification",
    });
  });

  it("still publishes and deploys when reused evidence skips full CI", () => {
    const release = readFileSync(join(repoRoot, ".github/workflows/release.yml"), "utf8");
    const jobBlock = (id: string) =>
      release.split(/^ {2}(?=[\w-]+:$)/m).find((block) => block.startsWith(`${id}:`)) ?? "";

    // Without a status function, a skipped ancestor skips the job as well.
    for (const [id, upstream] of [
      ["publish_images", "image_inputs"],
      ["deploy", "publish_images"],
    ] as const) {
      const condition = /^ {4}if: (.+)$/m.exec(jobBlock(id))?.[1] ?? "";
      expect(condition, id).toContain("!cancelled()");
      expect(condition, id).toContain(`needs.${upstream}.result == 'success'`);
      expect(condition, id).toContain("needs.guard_ref.result == 'success'");
    }
  });

  it("skips 404 workflows (e.g. unregistered release.yml) and still rethrows non-404 errors", () => {
    const required = ["Static Checks"];
    const hitWithMissingRelease = findEvidence({
      repo: REPO,
      tree: TREE_1,
      required,
      api: (path) => {
        if (path.includes("/workflows/release.yml/runs")) {
          throw Object.assign(new Error("gh: Not Found (HTTP 404)"), {
            status: 404,
          });
        }
        if (path.includes("/workflows/quality.yml/runs")) {
          return {
            workflow_runs: [
              {
                id: 303,
                head_sha: SHA_A,
                event: "push",
                conclusion: "success",
                created_at: "2026-12-19T12:00:00Z",
                head_commit: { tree_id: TREE_1 },
                head_repository: { full_name: REPO },
                repository: { full_name: REPO },
              },
            ],
          };
        }
        if (path.includes("/runs/303/jobs")) {
          return {
            jobs: [
              { name: "Static Checks", status: "completed", conclusion: "success" },
            ],
          };
        }
        return {};
      },
    });
    expect(hitWithMissingRelease).toEqual({
      reuse: true,
      runId: 303,
      headSha: SHA_A,
      workflow: "quality.yml",
      matchedBy: "tree",
    });

    // 404 signaled purely via gh stderr string (no numeric status property) is also skipped.
    const hitWithStderr404 = findEvidence({
      repo: REPO,
      tree: TREE_1,
      required,
      api: (path) => {
        if (path.includes("/workflows/release.yml/runs")) {
          throw Object.assign(new Error("Command failed: gh api"), {
            stderr: "gh: Not Found (HTTP 404)",
          });
        }
        if (path.includes("/workflows/quality.yml/runs")) {
          return { workflow_runs: [] };
        }
        return {};
      },
    });
    expect(hitWithStderr404).toEqual({ reuse: false });

    // Non-404 API errors must still propagate.
    expect(() =>
      findEvidence({
        repo: REPO,
        tree: TREE_1,
        required,
        api: () => {
          throw new Error("gh: Internal Server Error (HTTP 500)");
        },
      }),
    ).toThrow("HTTP 500");
  });
});

describe("CI and release shell scripts", () => {
  it("runner-disk-guard.sh prunes stale 21-char nanoid Vitest dirs and enforces min free MB", () => {
    const fakeTmp = makeTempDir("tx-disk-guard-");
    const staleNanoid = join(fakeTmp, "AbCdEfGhIjKlMnOpQrSt1");
    const freshNanoid = join(fakeTmp, "ZyXwVuTsRqPoNmLkJiHg2");
    const nonMatching = join(fakeTmp, "regular-dir");
    const symlinkTarget = join(fakeTmp, "real-target-keep");
    const symlinkNanoid = join(fakeTmp, "LmNoPqRsTuVwXyZaBcDe3");

    mkdirSync(join(staleNanoid, "client"), { recursive: true });
    mkdirSync(join(freshNanoid, "client"), { recursive: true });
    mkdirSync(join(nonMatching, "client"), { recursive: true });
    mkdirSync(join(symlinkTarget, "client"), { recursive: true });
    symlinkSync(symlinkTarget, symlinkNanoid);

    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(join(staleNanoid, "client"), twoHoursAgo, twoHoursAgo);
    utimesSync(staleNanoid, twoHoursAgo, twoHoursAgo);
    utimesSync(join(symlinkTarget, "client"), twoHoursAgo, twoHoursAgo);
    utimesSync(symlinkTarget, twoHoursAgo, twoHoursAgo);

    execFileSync("bash", [join(repoRoot, "scripts/deploy/ci/runner-disk-guard.sh")], {
      env: {
        ...process.env,
        RUNNER_DISK_GUARD_TMP_DIR: fakeTmp,
        RUNNER_DISK_GUARD_STALE_MINUTES: "60",
        RUNNER_DISK_GUARD_MIN_FREE_MB: "1",
        RUNNER_DISK_GUARD_CHECK_PATH: fakeTmp,
      },
      encoding: "utf8",
    });

    expect(existsSync(staleNanoid)).toBe(false);
    expect(existsSync(freshNanoid)).toBe(true);
    expect(existsSync(nonMatching)).toBe(true);
    expect(existsSync(symlinkNanoid)).toBe(true);
    expect(existsSync(join(symlinkTarget, "client"))).toBe(true);

    // Impossible minimum MB forces fail-fast exit 1.
    expect(() =>
      execFileSync(
        "bash",
        [join(repoRoot, "scripts/deploy/ci/runner-disk-guard.sh")],
        {
          env: {
            ...process.env,
            RUNNER_DISK_GUARD_TMP_DIR: fakeTmp,
            RUNNER_DISK_GUARD_MIN_FREE_MB: "999999999",
            RUNNER_DISK_GUARD_CHECK_PATH: fakeTmp,
          },
          stdio: "pipe",
        },
      ),
    ).toThrow();
  });

  it("verify-served-release.sh retries until /health commit matches and fails on mismatch", async () => {
    let calls = 0;
    const expectedCommit = "0123456789abcdef0123456789abcdef01234567";
    const server = createServer((req, res) => {
      if (req.url === "/health") {
        calls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        const commit = calls < 2 ? "fedcba9876543210" : expectedCommit;
        res.end(JSON.stringify({ status: "ok", commit, provider: "postgres" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolvePromise) => {
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const { stdout: output } = await execFileAsync(
        "bash",
        [
          join(repoRoot, "scripts/deploy/verify-served-release.sh"),
          `http://127.0.0.1:${port}`,
          expectedCommit,
        ],
        {
          env: {
            ...process.env,
            VERIFY_SERVED_ATTEMPTS: "3",
            VERIFY_SERVED_SLEEP_SECONDS: "0",
          },
          encoding: "utf8",
        },
      );
      expect(output).toContain("Served release confirmed");
      expect(calls).toBe(2);

      // Mismatched commit must fail fast once retries exhaust.
      await expect(
        execFileAsync(
          "bash",
          [
            join(repoRoot, "scripts/deploy/verify-served-release.sh"),
            `http://127.0.0.1:${port}`,
            "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          ],
          {
            env: {
              ...process.env,
              VERIFY_SERVED_ATTEMPTS: "2",
              VERIFY_SERVED_SLEEP_SECONDS: "0",
            },
            encoding: "utf8",
          },
        ),
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
    }
  });

  it("verify-served-release.sh preserves empty JSON fields without shifting commit or status", async () => {
    let payload: Record<string, string> = {
      status: "ok",
      commit: "",
      provider: "0123456789abcdef",
    };
    const server = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolvePromise) => {
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      // Empty middle field (commit="") must NOT pull provider into commit.
      await expect(
        execFileAsync(
          "bash",
          [
            join(repoRoot, "scripts/deploy/verify-served-release.sh"),
            `http://127.0.0.1:${port}`,
            "0123456789abcdef",
          ],
          {
            env: {
              ...process.env,
              VERIFY_SERVED_ATTEMPTS: "1",
              VERIFY_SERVED_SLEEP_SECONDS: "0",
            },
            encoding: "utf8",
          },
        ),
      ).rejects.toThrow();

      // Empty leading field (status="") must NOT pull commit into status.
      payload = {
        status: "",
        commit: "ok",
        provider: "0123456789abcdef",
      };
      await expect(
        execFileAsync(
          "bash",
          [
            join(repoRoot, "scripts/deploy/verify-served-release.sh"),
            `http://127.0.0.1:${port}`,
            "0123456789abcdef",
          ],
          {
            env: {
              ...process.env,
              VERIFY_SERVED_ATTEMPTS: "1",
              VERIFY_SERVED_SLEEP_SECONDS: "0",
            },
            encoding: "utf8",
          },
        ),
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
    }
  });

  it("setup-pnpm-store.sh unifies tilde PNPM_STORE_DIR and exports store env vars", () => {
    const work = makeTempDir("tx-pnpm-store-");
    const fakeHome = join(work, "home");
    const fakeXdg = join(work, "other-xdg");
    const githubEnv = join(work, "github-env");
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(fakeXdg, { recursive: true });
    writeFileSync(githubEnv, "");

    execFileSync(
      "bash",
      [join(repoRoot, "scripts/deploy/ci/setup-pnpm-store.sh"), "--no-install"],
      {
        env: {
          ...process.env,
          HOME: fakeHome,
          XDG_CACHE_HOME: fakeXdg,
          PNPM_STORE_DIR: "~/.cache/tx-agent-kit-ci/pnpm-store",
          GITHUB_ENV: githubEnv,
        },
        encoding: "utf8",
      },
    );

    const expected = join(fakeHome, ".cache/tx-agent-kit-ci/pnpm-store");
    expect(existsSync(expected)).toBe(true);
    expect(existsSync(join(work, "~"))).toBe(false);
    const written = readFileSync(githubEnv, "utf8");
    expect(written).toContain(`PNPM_STORE_DIR=${expected}`);
    expect(written).toContain(`npm_config_store_dir=${expected}`);
    expect(written).toContain(`pnpm_config_store_dir=${expected}`);
  });

  it("source-env.sh caches resolved 1Password env files with mode 700/600 and avoids repeat op calls", () => {
    const work = makeTempDir("tx-source-env-");
    const cacheDir = join(work, "cache");
    const fakeBin = join(work, "bin");
    const countFile = join(work, "op-count.txt");
    const envFile = join(work, ".env.dev");

    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(countFile, "0");
    writeFileSync(envFile, "SECRET_TOKEN=op://vault/item/secret\n");

    const fakeOp = join(fakeBin, "op");
    writeFileSync(
      fakeOp,
      `#!/usr/bin/env bash
set -euo pipefail
count="$(cat "${countFile}")"
echo "$((count + 1))" > "${countFile}"
out=""
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "-o" ]]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
printf 'SECRET_TOKEN=resolved-secret-value\\n' > "$out"
`,
    );
    chmodSync(fakeOp, 0o755);

    const runSourceEnv = () =>
      execFileSync(
        "bash",
        [
          "-c",
          `source "${join(repoRoot, "scripts/lib/source-env.sh")}" && source_env "${envFile}" && printf '%s' "$SECRET_TOKEN"`,
        ],
        {
          env: {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            OP_SERVICE_ACCOUNT_TOKEN: "test-token",
            TX_SOURCE_ENV_CACHE_DIR: cacheDir,
            TX_SOURCE_ENV_CACHE_TTL_SECONDS: "28800",
          },
          encoding: "utf8",
        },
      );

    // First call invokes op and populates cache.
    expect(runSourceEnv()).toBe("resolved-secret-value");
    expect(readFileSync(countFile, "utf8").trim()).toBe("1");
    expect(statSync(cacheDir).mode & 0o777).toBe(0o700);

    // Second call hits cache without invoking op again.
    expect(runSourceEnv()).toBe("resolved-secret-value");
    expect(readFileSync(countFile, "utf8").trim()).toBe("1");

    // Changing .env content invalidates cache key and invokes op again.
    writeFileSync(
      envFile,
      "SECRET_TOKEN=op://vault/item/secret\nEXTRA=plain\n",
    );
    expect(runSourceEnv()).toBe("resolved-secret-value");
    expect(readFileSync(countFile, "utf8").trim()).toBe("2");
  });

  it("source-env.sh resolves quoted op:// references, preserves caller shell options, and cleans up temp secrets on syntax error", () => {
    const work = makeTempDir("tx-source-env-hardening-");
    const fakeBin = join(work, "bin");
    const fakeTmp = join(work, "tmp");
    const cacheDir = join(work, "cache");
    const countFile = join(work, "op-count.txt");
    mkdirSync(fakeBin, { recursive: true });
    mkdirSync(fakeTmp, { recursive: true });
    writeFileSync(countFile, "0");

    const fakeOp = join(fakeBin, "op");
    writeFileSync(
      fakeOp,
      `#!/usr/bin/env bash
set -euo pipefail
count="$(cat "${countFile}")"
echo "$((count + 1))" > "${countFile}"
out=""
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "-o" ]]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
if [[ "\${FAKE_OP_BAD_SYNTAX:-0}" == "1" ]]; then
  printf 'SECRET_TOKEN="unterminated-secret-value\\n' > "$out"
else
  printf 'SECRET_DOUBLE=from-double\\nSECRET_SINGLE=from-single\\n' > "$out"
fi
`,
    );
    chmodSync(fakeOp, 0o755);

    // 1. Sourcing source-env.sh must NEVER enable errexit, nounset, pipefail, or allexport.
    const optsReport = execFileSync(
      "bash",
      [
        "-c",
        `set +euo pipefail +a
source "${join(repoRoot, "scripts/lib/source-env.sh")}"
printf 'flags=%s pipefail=%s' "$-" "$(shopt -po pipefail)"`,
      ],
      { encoding: "utf8" },
    );
    const flagsMatch = /flags=([^\s]+)/.exec(optsReport);
    expect(flagsMatch?.[1] ?? "").not.toMatch(/[eua]/);
    expect(optsReport).toContain("set +o pipefail");

    // 2. Quoted op:// values (both double and single quotes) must invoke op inject.
    const quotedEnv = join(work, ".env.quoted");
    writeFileSync(
      quotedEnv,
      'SECRET_DOUBLE="op://vault/item/double"\nexport SECRET_SINGLE=\'op://vault/item/single\'\n',
    );
    const quotedOut = execFileSync(
      "bash",
      [
        "-c",
        `source "${join(repoRoot, "scripts/lib/source-env.sh")}"
source_env "${quotedEnv}"
allexport=off
case "$-" in *a*) allexport=on ;; esac
printf '%s|%s|allexport=%s' "$SECRET_DOUBLE" "$SECRET_SINGLE" "$allexport"`,
      ],
      {
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          TMPDIR: fakeTmp,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_CACHE_DIR: cacheDir,
        },
        encoding: "utf8",
      },
    );
    expect(quotedOut).toBe("from-double|from-single|allexport=off");
    expect(readFileSync(countFile, "utf8").trim()).toBe("1");

    // Caller with allexport already enabled keeps allexport enabled.
    const keepAllexport = execFileSync(
      "bash",
      [
        "-c",
        `set -a
source "${join(repoRoot, "scripts/lib/source-env.sh")}"
source_env "${quotedEnv}"
allexport=off
case "$-" in *a*) allexport=on ;; esac
printf '%s' "$allexport"`,
      ],
      {
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          TMPDIR: fakeTmp,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_CACHE_DIR: cacheDir,
        },
        encoding: "utf8",
      },
    );
    expect(keepAllexport.trim()).toBe("on");

    // 3. Syntax error in resolved output must clean up TMPDIR secret file and restore allexport.
    const badEnv = join(work, ".env.bad");
    writeFileSync(badEnv, 'SECRET_TOKEN="op://vault/item/bad"\n');
    const syntaxResult = execFileSync(
      "bash",
      [
        "-c",
        `set +a
source "${join(repoRoot, "scripts/lib/source-env.sh")}"
status=0
source_env "${badEnv}" 2>/dev/null || status=$?
allexport=off
case "$-" in *a*) allexport=on ;; esac
printf 'status=%s allexport=%s' "$status" "$allexport"`,
      ],
      {
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          TMPDIR: fakeTmp,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_NO_CACHE: "1",
          FAKE_OP_BAD_SYNTAX: "1",
        },
        encoding: "utf8",
      },
    );
    expect(syntaxResult).toMatch(/^status=[1-9][0-9]* allexport=off$/);
    const leaked = readdirSync(fakeTmp).filter((entry) =>
      entry.startsWith("txak-node-env"),
    );
    expect(leaked).toEqual([]);

    // 4. Mid-string and template {{ op://... }} references invoke op inject, while commented op:// lines do not.
    const templateEnv = join(work, ".env.template");
    writeFileSync(
      templateEnv,
      '# COMMENTED_ONLY=op://vault/item/ignored\nDATABASE_URL="postgres://u:{{ op://vault/item/double }}@host/db"\n',
    );
    const beforeCount = Number(readFileSync(countFile, "utf8").trim());
    const templateOut = execFileSync(
      "bash",
      [
        "-c",
        `source "${join(repoRoot, "scripts/lib/source-env.sh")}"
source_env "${templateEnv}"
printf '%s' "$SECRET_DOUBLE"`,
      ],
      {
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          TMPDIR: fakeTmp,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_NO_CACHE: "1",
        },
        encoding: "utf8",
      },
    );
    expect(templateOut).toBe("from-double");
    expect(Number(readFileSync(countFile, "utf8").trim())).toBe(
      beforeCount + 1,
    );

    const commentOnlyEnv = join(work, ".env.comment-only");
    writeFileSync(
      commentOnlyEnv,
      "# SECRET_IGNORED=op://vault/item/ignored\nPLAIN_VAL=hello\n",
    );
    const commentOut = execFileSync(
      "bash",
      [
        "-c",
        `source "${join(repoRoot, "scripts/lib/source-env.sh")}"
source_env "${commentOnlyEnv}"
printf '%s' "$PLAIN_VAL"`,
      ],
      {
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          TMPDIR: fakeTmp,
          OP_SERVICE_ACCOUNT_TOKEN: "test-token",
          TX_SOURCE_ENV_NO_CACHE: "1",
        },
        encoding: "utf8",
      },
    );
    expect(commentOut).toBe("hello");
    expect(Number(readFileSync(countFile, "utf8").trim())).toBe(
      beforeCount + 1,
    );
  });
});

describe("compute-image-inputs (image-inputs-v2)", () => {
  const samplePackages = [
    { name: "@tx-agent-kit/runtime", path: "packages/runtime", dependencies: [] },
    {
      name: "@tx-agent-kit/application",
      path: "packages/application",
      dependencies: ["@tx-agent-kit/runtime"],
    },
    {
      name: "@tx-agent-kit/api",
      path: "apps/api",
      dependencies: ["@tx-agent-kit/application"],
    },
    {
      name: "@tx-agent-kit/worker",
      path: "apps/worker",
      dependencies: ["@tx-agent-kit/application"],
    },
    {
      name: "@tx-agent-kit/web",
      path: "apps/web",
      dependencies: ["@tx-agent-kit/runtime"],
    },
    {
      name: "@tx-agent-kit/cli",
      path: "apps/cli",
      dependencies: ["@tx-agent-kit/application"],
    },
  ];

  const baseEntries = [
    { mode: "100644", type: "blob", sha: "di1", path: ".dockerignore" },
    { mode: "100644", type: "blob", sha: "df1", path: "Dockerfile" },
    { mode: "100644", type: "blob", sha: "lock1", path: "pnpm-lock.yaml" },
    { mode: "100644", type: "blob", sha: "ws1", path: "pnpm-workspace.yaml" },
    { mode: "100644", type: "blob", sha: "pkg1", path: "package.json" },
    { mode: "100644", type: "blob", sha: "doc1", path: "README.md" },
    { mode: "100644", type: "blob", sha: "rt1", path: "packages/runtime/src/index.ts" },
    { mode: "100644", type: "blob", sha: "rtTest1", path: "packages/runtime/src/index.test.ts" },
    { mode: "100644", type: "blob", sha: "app1", path: "packages/application/src/index.ts" },
    { mode: "100644", type: "blob", sha: "api1", path: "apps/api/src/index.ts" },
    { mode: "100644", type: "blob", sha: "web1", path: "apps/web/src/main.ts" },
    { mode: "100644", type: "blob", sha: "wrk1", path: "apps/worker/src/index.ts" },
    { mode: "100644", type: "blob", sha: "cli1", path: "apps/cli/src/index.ts" },
    { mode: "100644", type: "blob", sha: "wt1", path: "scripts/worktree/create.ts" },
  ];

  it("resolves transitive workspace packages per target and ignores docs/tests/unrelated packages", () => {
    const apiPackages = resolveTransitivePackages(samplePackages, "api");
    expect(apiPackages.map((p) => p.name)).toEqual([
      "@tx-agent-kit/api",
      "@tx-agent-kit/application",
      "@tx-agent-kit/runtime",
      "@tx-agent-kit/web",
    ]);

    const workerPackages = resolveTransitivePackages(samplePackages, "worker");
    expect(workerPackages.map((p) => p.name)).toEqual([
      "@tx-agent-kit/application",
      "@tx-agent-kit/runtime",
      "@tx-agent-kit/worker",
    ]);

    const baseline = computeImageInputsFromTree({
      target: "api",
      entries: baseEntries,
      packages: samplePackages,
    });
    expect(baseline.schemaVersion).toBe(IMAGE_INPUTS_SCHEMA_VERSION);
    expect(baseline.imageTag).toMatch(/^img-[a-f0-9]{12}$/);
    expect(baseline.files).toContain("Dockerfile");
    expect(baseline.files).toContain("apps/api/src/index.ts");
    expect(baseline.files).toContain("apps/web/src/main.ts");
    expect(baseline.files).toContain("packages/runtime/src/index.ts");
    expect(baseline.files).not.toContain("README.md");
    expect(baseline.files).not.toContain("packages/runtime/src/index.test.ts");
    expect(baseline.files).not.toContain("apps/worker/src/index.ts");
    expect(baseline.files).not.toContain("apps/cli/src/index.ts");
    expect(baseline.files).not.toContain("scripts/worktree/create.ts");

    // Docs, tests, worker, and CLI edits must NOT invalidate the API image hash.
    const unchangedApi = computeImageInputsFromTree({
      target: "api",
      entries: baseEntries.map((entry) =>
        entry.path === "README.md" ||
        entry.path === "packages/runtime/src/index.test.ts" ||
        entry.path === "apps/worker/src/index.ts" ||
        entry.path === "apps/cli/src/index.ts"
          ? { ...entry, sha: `${entry.sha}-changed` }
          : entry,
      ),
      packages: samplePackages,
    });
    expect(unchangedApi.hash).toBe(baseline.hash);

    // Transitive runtime source or Dockerfile changes MUST invalidate the API image hash.
    const changedRuntime = computeImageInputsFromTree({
      target: "api",
      entries: baseEntries.map((entry) =>
        entry.path === "packages/runtime/src/index.ts"
          ? { ...entry, sha: "rt2" }
          : entry,
      ),
      packages: samplePackages,
    });
    expect(changedRuntime.hash).not.toBe(baseline.hash);

    const changedDockerfile = computeImageInputsFromTree({
      target: "api",
      entries: baseEntries.map((entry) =>
        entry.path === "Dockerfile" ? { ...entry, sha: "df2" } : entry,
      ),
      packages: samplePackages,
    });
    expect(changedDockerfile.hash).not.toBe(baseline.hash);

    expect(baseline.files).toContain(".dockerignore");
    const changedDockerignore = computeImageInputsFromTree({
      target: "api",
      entries: baseEntries.map((entry) =>
        entry.path === ".dockerignore" ? { ...entry, sha: "di2" } : entry,
      ),
      packages: samplePackages,
    });
    expect(changedDockerignore.hash).not.toBe(baseline.hash);
  });

  it("includes @tx-agent-kit/db, @tx-agent-kit/local-runtime, and Postgres migrations in Docker image inputs", () => {
    const packagesWithDb = [
      ...samplePackages,
      { name: "@tx-agent-kit/db", path: "packages/db", dependencies: [] },
      {
        name: "@tx-agent-kit/local-runtime",
        path: "packages/local-runtime",
        dependencies: ["@tx-agent-kit/runtime"],
      },
    ];
    const entriesWithDb = [
      ...baseEntries,
      {
        mode: "100644",
        type: "blob",
        sha: "mig1",
        path: "packages/db/migrations/postgres/control/0001_init/migration.sql",
      },
      {
        mode: "100644",
        type: "blob",
        sha: "lr1",
        path: "packages/local-runtime/src/state.ts",
      },
    ];

    const apiInputs = computeImageInputsFromTree({
      target: "api",
      entries: entriesWithDb,
      packages: packagesWithDb,
    });
    expect(apiInputs.packages).toContain("@tx-agent-kit/db");
    expect(apiInputs.packages).toContain("@tx-agent-kit/local-runtime");
    expect(apiInputs.files).toContain(
      "packages/db/migrations/postgres/control/0001_init/migration.sql",
    );
    expect(apiInputs.files).toContain("packages/local-runtime/src/state.ts");

    const workerInputs = computeImageInputsFromTree({
      target: "worker",
      entries: entriesWithDb,
      packages: packagesWithDb,
    });
    expect(workerInputs.packages).toContain("@tx-agent-kit/db");
    expect(workerInputs.packages).toContain("@tx-agent-kit/local-runtime");

    const migrationUpdated = computeImageInputsFromTree({
      target: "api",
      entries: entriesWithDb.map((entry) =>
        entry.path.endsWith("migration.sql")
          ? { ...entry, sha: "mig2" }
          : entry,
      ),
      packages: packagesWithDb,
    });
    expect(migrationUpdated.hash).not.toBe(apiInputs.hash);
  });
});
