import { describe, expect, it } from "vitest";
import {
  analyzeFileMetrics,
  computeChurnAndCoChanges,
  parseGitCommitFiles,
} from "./code-quality-audit.mjs";

describe("code-quality-audit", () => {
  it("parses git commit logs and computes churn and temporal co-change pairs", () => {
    const rawLog = [
      "---COMMIT---",
      "apps/api/src/a.ts",
      "apps/api/src/b.ts",
      "---COMMIT---",
      "apps/api/src/a.ts",
      "apps/api/src/b.ts",
      "apps/api/src/c.ts",
      "---COMMIT---",
      "apps/api/src/a.ts",
      "README.md",
    ].join("\n");

    const commits = parseGitCommitFiles(rawLog);
    expect(commits).toHaveLength(3);

    const tracked = new Set([
      "apps/api/src/a.ts",
      "apps/api/src/b.ts",
      "apps/api/src/c.ts",
    ]);
    const { churn, coChangePairs } = computeChurnAndCoChanges(commits, tracked);
    expect(churn.get("apps/api/src/a.ts")).toBe(3);
    expect(churn.get("apps/api/src/b.ts")).toBe(2);
    expect(churn.get("apps/api/src/c.ts")).toBe(1);
    expect(coChangePairs).toEqual([
      {
        fileA: "apps/api/src/a.ts",
        fileB: "apps/api/src/b.ts",
        sharedCommits: 2,
        coupling: 0.67,
      },
    ]);
  });

  it("analyzes file lines, imports, cognitive complexity, and mutable bindings", () => {
    const sample = `
import { a } from "./a";
import { b } from "./b";

export function process(x: boolean, y: boolean) {
  let count = 0;
  let flag = false;
  if (x) {
    if (y) {
      count += 1;
      flag = true;
    }
  }
  return flag ? count : a + b;
}
`;
    const metrics = analyzeFileMetrics("apps/api/src/sample.ts", sample);
    expect(metrics.imports).toBe(2);
    expect(metrics.functionCount).toBe(1);
    expect(metrics.maxMutable).toBe(2);
    expect(metrics.maxCognitive).toBe(4); // if (1) + nested if (2) + ternary (1)
    expect(metrics.codeLines).toBeGreaterThan(10);
  });
});
