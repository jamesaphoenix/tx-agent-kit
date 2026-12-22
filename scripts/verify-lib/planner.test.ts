import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sortLongestFirst } from "../test/longest-first-sequencer.ts";
import { buildVerifyLanes, parseVerifyArgs } from "./cli.mjs";
import {
  runGeneratedChecks,
  selectGeneratedChecks,
} from "./generated-artefacts.mjs";
import {
  changedFiles,
  createPlan,
  documentationOnly,
  isGlobalInput,
  isLocalToolState,
  isTestFile,
  parseWorkspacePatterns,
  selectChecks,
  workspaceMatches,
} from "./planner.mjs";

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

const samplePackages = [
  {
    name: "@tx-agent-kit/runtime",
    path: "packages/runtime",
    scripts: {},
    dependencies: [],
    testFiles: ["packages/runtime/src/errors.test.ts"],
    integrationFiles: [],
    buildFiles: [],
    nativeFiles: [],
    hermeticFiles: [],
  },
  {
    name: "@domains/organization",
    path: "packages/domains/organization",
    scripts: {},
    dependencies: ["@tx-agent-kit/runtime"],
    testFiles: ["packages/domains/organization/src/api.test.ts"],
    integrationFiles: [],
    buildFiles: [],
    nativeFiles: [],
    hermeticFiles: [],
  },
  {
    name: "@domains/credits",
    path: "packages/domains/credits",
    scripts: {},
    dependencies: ["@tx-agent-kit/runtime"],
    testFiles: ["packages/domains/credits/src/cost.test.ts"],
    integrationFiles: ["packages/domains/credits/src/service.integration.test.ts"],
    buildFiles: [],
    nativeFiles: [],
    hermeticFiles: [],
  },
  {
    name: "@tx-agent-kit/api",
    path: "apps/api",
    scripts: {},
    dependencies: ["@domains/organization", "@domains/credits"],
    testFiles: ["apps/api/src/telemetry.test.ts"],
    integrationFiles: ["apps/api/src/index.integration.test.ts"],
    buildFiles: ["apps/api/src/index.build.test.ts"],
    nativeFiles: [],
    hermeticFiles: [],
  },
  {
    name: "@tx-agent-kit/web",
    path: "apps/web",
    scripts: { build: "vite build", test: "pnpm -w test:frontend" },
    dependencies: ["@tx-agent-kit/runtime"],
    testFiles: [
      "apps/web/src/features/auth/auth.play.test.ts",
      "apps/web/src/app/navigation.story.test.ts",
    ],
    integrationFiles: [],
    buildFiles: [],
    nativeFiles: [],
    hermeticFiles: [],
  },
];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

describe("parseWorkspacePatterns & workspaceMatches", () => {
  it("parses pnpm-workspace.yaml dynamically and ignores other top-level keys", () => {
    const yaml = `
packages:
  - apps/*
  - 'packages/domains/*'
  - "packages/runtime" # inline comment
  - "!apps/ignored"

catalog:
  effect: 4.2.1

onlyBuiltDependencies:
  - esbuild
`;
    const patterns = parseWorkspacePatterns(yaml);
    expect(patterns).toEqual([
      "apps/*",
      "packages/domains/*",
      "packages/runtime",
      "!apps/ignored",
    ]);
    expect(workspaceMatches("apps/api", patterns)).toBe(true);
    expect(workspaceMatches("packages/domains/auth", patterns)).toBe(true);
    expect(workspaceMatches("apps/ignored", patterns)).toBe(false);
    expect(workspaceMatches("scripts/verify-lib", patterns)).toBe(false);
  });
});

describe("documentationOnly", () => {
  it("ignores markdown files, docs/**, and LICENSE while keeping docs/generated/**", () => {
    expect(documentationOnly("README.md")).toBe(true);
    expect(documentationOnly("AGENTS.md")).toBe(true);
    expect(documentationOnly("LICENSE")).toBe(true);
    expect(documentationOnly("docs/ARCHITECTURE.md")).toBe(true);
    expect(documentationOnly("docs/images/dashboard.png")).toBe(true);
    expect(documentationOnly("packages/domains/auth/README.md")).toBe(true);

    expect(documentationOnly("docs/generated/agent-operations.md")).toBe(false);
    expect(documentationOnly("docs/generated/agent-operations.json")).toBe(false);
    expect(documentationOnly(".agents/skills/project-operations/SKILL.md")).toBe(
      false,
    );
    expect(documentationOnly("apps/web/src/content/guide.md")).toBe(false);
    expect(documentationOnly("apps/web/README.md")).toBe(false);
    expect(documentationOnly("packages/runtime/src/errors.ts")).toBe(false);
  });
});

describe("selectChecks", () => {
  it("does NOT propagate test-file edits to transitive dependents", () => {
    const testCases = [
      {
        file: "packages/runtime/src/errors.test.ts",
        expectedPkg: "@tx-agent-kit/runtime",
      },
      {
        file: "packages/runtime/src/url.spec.ts",
        expectedPkg: "@tx-agent-kit/runtime",
      },
      {
        file: "packages/domains/credits/src/service.integration.test.ts",
        expectedPkg: "@domains/credits",
      },
      {
        file: "apps/web/src/features/auth/auth.play.test.ts",
        expectedPkg: "@tx-agent-kit/web",
      },
      {
        file: "apps/web/src/app/navigation.story.test.ts",
        expectedPkg: "@tx-agent-kit/web",
      },
    ];

    for (const tc of testCases) {
      expect(isTestFile(tc.file)).toBe(true);
      const plan = selectChecks({
        packages: samplePackages,
        changes: {
          base: "origin/main",
          mergeBase: "abc123",
          files: [tc.file],
          fallback: null,
        },
      });
      expect(plan.selection).toBe("affected");
      expect(plan.docsOnly).toBe(false);
      expect(plan.packages.map((pkg) => pkg.name)).toEqual([tc.expectedPkg]);
      expect(plan.packages[0]?.testOnly).toBe(true);
      expect(plan.packages[0]?.propagates).toBe(false);
    }
  });

  it("expands non-test source edits transitively across workspace dependents", () => {
    const plan = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/main",
        mergeBase: "abc123",
        files: ["packages/runtime/src/errors.ts"],
        fallback: null,
      },
    });
    expect(plan.selection).toBe("affected");
    expect(plan.packages.map((pkg) => pkg.name)).toEqual([
      "@domains/credits",
      "@domains/organization",
      "@tx-agent-kit/api",
      "@tx-agent-kit/runtime",
      "@tx-agent-kit/web",
    ]);
    const runtime = plan.packages.find(
      (pkg) => pkg.name === "@tx-agent-kit/runtime",
    );
    const api = plan.packages.find((pkg) => pkg.name === "@tx-agent-kit/api");
    expect(runtime?.direct).toBe(true);
    expect(runtime?.propagates).toBe(true);
    expect(runtime?.testOnly).toBe(false);
    expect(api?.direct).toBe(false);
    expect(api?.reasons[0]).toContain("Depends on changed package");
  });

  it("propagates when a package has both test and non-test edits", () => {
    const plan = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/main",
        mergeBase: "abc123",
        files: [
          "packages/domains/organization/src/api.test.ts",
          "packages/domains/organization/src/service.ts",
        ],
        fallback: null,
      },
    });
    expect(plan.selection).toBe("affected");
    expect(plan.packages.map((pkg) => pkg.name)).toEqual([
      "@domains/organization",
      "@tx-agent-kit/api",
    ]);
  });

  it("marks docs-only diffs cleanly and skips heavy verify lanes", () => {
    const plan = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/main",
        mergeBase: "abc123",
        files: ["README.md", "docs/ARCHITECTURE.md", "LICENSE"],
        fallback: null,
      },
    });
    expect(plan.selection).toBe("affected");
    expect(plan.docsOnly).toBe(true);
    expect(plan.packages).toEqual([]);
    expect(plan.ignored).toHaveLength(3);

    const fastLanes = buildVerifyLanes(plan, "fast");
    expect(fastLanes.lanes).toEqual([]);
    expect(fastLanes.skipReason).toContain("Docs-only");
  });

  it("fails closed to selection='full' on global inputs and unknown ownership", () => {
    const globalInputs = [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.json",
      ".oxlintrc.json",
      "vitest.config.ts",
      "vitest.integration.config.ts",
      "Dockerfile",
      "docker-compose.yml",
      "docker-compose.prod.yml",
      "execution.config.json",
      "packages/tooling/lint/rules/effect-core.mjs",
      "docs/generated/agent-operations.md",
      "unowned-root-file.ts",
    ];

    for (const file of globalInputs) {
      const plan = selectChecks({
        packages: samplePackages,
        changes: {
          base: "origin/main",
          mergeBase: "abc123",
          files: [file],
          fallback: null,
        },
      });
      expect(plan.selection, `expected full for ${file}`).toBe("full");
      expect(plan.fallbackReasons.length).toBeGreaterThan(0);
      expect(plan.packages).toHaveLength(samplePackages.length);
    }

    expect(isGlobalInput("pnpm-lock.yaml")).toBe(true);
    expect(isGlobalInput("packages/tooling/lint/plugin.mjs")).toBe(true);
    expect(isGlobalInput("packages/runtime/src/errors.ts")).toBe(false);
  });

  it("ignores local .tx/ task state without forcing a full-suite fallback", () => {
    expect(isLocalToolState(".tx/tasks.db")).toBe(true);
    expect(isLocalToolState(".tx/tasks.db-wal")).toBe(true);
    expect(isLocalToolState(".tx")).toBe(true);
    expect(isLocalToolState("packages/runtime/src/errors.ts")).toBe(false);

    const onlyTx = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/main",
        mergeBase: "abc123",
        files: [".tx/tasks.db", ".tx/tasks.db-wal"],
        fallback: null,
      },
    });
    expect(onlyTx.selection).toBe("affected");
    expect(onlyTx.fallbackReasons).toEqual([]);
    expect(onlyTx.packages).toEqual([]);
    expect(onlyTx.ignored).toEqual([
      { file: ".tx/tasks.db", reason: "Local tool state" },
      { file: ".tx/tasks.db-wal", reason: "Local tool state" },
    ]);

    const txWithTest = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/main",
        mergeBase: "abc123",
        files: [".tx/tasks.db", "packages/runtime/src/errors.test.ts"],
        fallback: null,
      },
    });
    expect(txWithTest.selection).toBe("affected");
    expect(txWithTest.packages.map((pkg) => pkg.name)).toEqual([
      "@tx-agent-kit/runtime",
    ]);
  });

  it("fails closed when merge-base lookup reported a fallback", () => {
    const plan = selectChecks({
      packages: samplePackages,
      changes: {
        base: "origin/missing",
        mergeBase: null,
        files: [],
        fallback: "No usable merge base for origin/missing",
      },
    });
    expect(plan.selection).toBe("full");
    expect(plan.fallbackReasons).toEqual([
      "No usable merge base for origin/missing",
    ]);
  });
});

describe("git integration: renames, deletions, staged, unstaged, untracked", () => {
  function initFixtureRepo(): string {
    const repo = makeTempDir("tx-verify-planner-");
    git(repo, ["init", "-b", "main"]);
    git(repo, ["config", "user.email", "ci@example.com"]);
    git(repo, ["config", "user.name", "CI Test"]);

    writeFileSync(
      join(repo, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n  - apps/*\n",
    );
    mkdirSync(join(repo, "packages/core/src"), { recursive: true });
    writeFileSync(
      join(repo, "packages/core/package.json"),
      JSON.stringify({ name: "@fixture/core" }),
    );
    writeFileSync(
      join(repo, "packages/core/src/index.ts"),
      "export const a = 1;\n",
    );
    writeFileSync(
      join(repo, "packages/core/src/old.ts"),
      "export const oldVal = 2;\n",
    );
    writeFileSync(
      join(repo, "packages/core/src/index.test.ts"),
      "export {};\n",
    );

    mkdirSync(join(repo, "apps/api/src"), { recursive: true });
    writeFileSync(
      join(repo, "apps/api/package.json"),
      JSON.stringify({
        name: "@fixture/api",
        dependencies: { "@fixture/core": "workspace:*" },
      }),
    );
    writeFileSync(
      join(repo, "apps/api/src/index.ts"),
      "export const handler = true;\n",
    );
    writeFileSync(
      join(repo, "apps/api/src/index.test.ts"),
      "export {};\n",
    );

    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "initial"]);
    git(repo, ["checkout", "-b", "feature"]);
    return repo;
  }

  it("preserves both old and new paths on git mv renames and detects deletions", () => {
    const repo = initFixtureRepo();
    git(repo, [
      "mv",
      "packages/core/src/old.ts",
      "packages/core/src/renamed.ts",
    ]);
    git(repo, ["commit", "-m", "rename source file"]);

    const diff = changedFiles(repo, "main");
    expect(diff.files).toEqual([
      "packages/core/src/old.ts",
      "packages/core/src/renamed.ts",
    ]);

    const plan = createPlan(repo, "main");
    expect(plan.selection).toBe("affected");
    expect(plan.packages.map((pkg) => pkg.name)).toEqual([
      "@fixture/api",
      "@fixture/core",
    ]);

    git(repo, ["rm", "packages/core/src/renamed.ts"]);
    git(repo, ["commit", "-m", "delete source file"]);
    const afterDelete = createPlan(repo, "main");
    expect(afterDelete.changedFiles).toContain("packages/core/src/old.ts");
    expect(afterDelete.packages.map((pkg) => pkg.name)).toEqual([
      "@fixture/api",
      "@fixture/core",
    ]);
  });

  it("unions staged, unstaged, and untracked files without losing staged edits", () => {
    const repo = initFixtureRepo();
    writeFileSync(
      join(repo, "packages/core/src/index.test.ts"),
      "export const staged = true;\n",
    );
    git(repo, ["add", "packages/core/src/index.test.ts"]);
    // Revert working tree copy while keeping staged change in index.
    writeFileSync(join(repo, "packages/core/src/index.test.ts"), "export {};\n");
    writeFileSync(
      join(repo, "apps/api/src/untracked.test.ts"),
      "export {};\n",
    );

    const plan = createPlan(repo, "main");
    expect(plan.selection).toBe("affected");
    expect(plan.changedFiles).toContain("packages/core/src/index.test.ts");
    expect(plan.changedFiles).toContain("apps/api/src/untracked.test.ts");
    // Both edits are test-only; neither propagates.
    expect(plan.packages.every((pkg) => pkg.testOnly)).toBe(true);
  });

  it("fails closed to full when given an unknown base ref", () => {
    const repo = initFixtureRepo();
    const plan = createPlan(repo, "origin/does-not-exist");
    expect(plan.selection).toBe("full");
    expect(plan.mergeBase).toBeNull();
  });
});

describe("parseVerifyArgs & generated-artefacts", () => {
  it("parses plan/fast/pr flags cleanly and rejects invalid commands", () => {
    expect(parseVerifyArgs(["plan", "--base", "main", "--json"])).toEqual({
      command: "plan",
      base: "main",
      json: true,
    });
    expect(parseVerifyArgs(["pr"])).toEqual({
      command: "pr",
      base: process.env.VERIFY_BASE_REF ?? "origin/main",
      json: false,
    });
    expect(() => parseVerifyArgs(["unknown"])).toThrow();
  });

  it("selects generated artefact drift checks only for matching input files", () => {
    expect(selectGeneratedChecks(["apps/web/src/features/auth/auth-page.ts"])).toEqual([]);

    const schemaChecks = selectGeneratedChecks([
      "packages/domains/billing/src/schema.internal.ts",
    ]);
    expect(schemaChecks.map((check) => check.id)).toEqual([
      "factories",
      "migrations",
    ]);
    expect(schemaChecks.map((check) => check.repairCommand)).toEqual([
      "pnpm factories:sync",
      "pnpm db:generate",
    ]);

    const dbControlChecks = selectGeneratedChecks(["packages/db/src/control.ts"]);
    expect(dbControlChecks.map((check) => check.id)).toEqual(["factories"]);

    const dbTenantChecks = selectGeneratedChecks(["packages/db/src/tenant.ts"]);
    expect(dbTenantChecks.map((check) => check.id)).toEqual(["factories"]);

    const appApiChecks = selectGeneratedChecks([
      "packages/application/src/api.ts",
    ]);
    expect(appApiChecks.map((check) => check.id)).toEqual(["agents"]);
    expect(appApiChecks[0]?.repairCommand).toBe(
      "pnpm exec tsx scripts/generate-agent-instructions.ts",
    );

    const allChecks = selectGeneratedChecks([
      "packages/domains/credits/src/schema.ts",
      "packages/application/src/platform/protocols.ts",
      "apps/api/package.json",
    ]);
    expect(allChecks.map((check) => check.id)).toEqual([
      "factories",
      "migrations",
      "agents",
      "lockfile",
    ]);

    const outcome = runGeneratedChecks({
      root: process.cwd(),
      files: ["packages/domains/credits/src/testing.ts"],
      runner: () => ({ status: 1, output: "Missing test factory: credits.foo" }),
    });
    expect(outcome.failures).toHaveLength(1);
    expect(outcome.failures[0]?.check.repairCommand).toBe("pnpm factories:sync");
  });

  it("handles stdout EPIPE cleanly when verify plan is piped to head", () => {
    const out = execFileSync(
      "bash",
      [
        "-c",
        "set -o pipefail; node scripts/verify plan --json 2>&1 | head -n 1",
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
      },
    );
    expect(out.trim()).toBe("{");
  });
});

describe("sortLongestFirst sequencer helper", () => {
  it("orders slowest known durations first and uses heuristic weights as fallback", () => {
    const specs = [
      { moduleId: "packages/runtime/src/url.test.ts" },
      { moduleId: "apps/api/src/index.integration.test.ts" },
      { moduleId: "apps/web/src/features/auth/auth.play.test.ts" },
    ];
    const heuristicOrder = sortLongestFirst(specs);
    expect(heuristicOrder.map((spec) => spec.moduleId)).toEqual([
      "apps/api/src/index.integration.test.ts",
      "apps/web/src/features/auth/auth.play.test.ts",
      "packages/runtime/src/url.test.ts",
    ]);

    const timedOrder = sortLongestFirst(specs, {
      durationsMs: {
        "packages/runtime/src/url.test.ts": 5000,
        "apps/api/src/index.integration.test.ts": 1000,
        "apps/web/src/features/auth/auth.play.test.ts": 3000,
      },
    });
    expect(timedOrder.map((spec) => spec.moduleId)).toEqual([
      "packages/runtime/src/url.test.ts",
      "apps/web/src/features/auth/auth.play.test.ts",
      "apps/api/src/index.integration.test.ts",
    ]);
  });
});
