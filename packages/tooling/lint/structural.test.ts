import { describe, expect, it } from "vitest";
import {
  checkFolderSprawl,
  checkRelativeImportCycles,
  findCircularDependencies,
  resolveRelativeModule,
} from "./structural";

describe("findCircularDependencies (Tarjan SCC)", () => {
  it("returns empty for acyclic directed graphs", () => {
    const graph = new Map<string, readonly string[]>([
      ["a.ts", ["b.ts", "c.ts"]],
      ["b.ts", ["d.ts"]],
      ["c.ts", ["d.ts"]],
      ["d.ts", []],
    ]);
    expect(findCircularDependencies(graph)).toEqual([]);
  });

  it("detects 2-node, 3-node, and self-loop cycles", () => {
    const graph = new Map<string, readonly string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
      ["c.ts", ["a.ts"]],
      ["self.ts", ["self.ts"]],
      ["leaf.ts", []],
    ]);
    expect(findCircularDependencies(graph)).toEqual([
      ["a.ts", "b.ts", "c.ts"],
      ["self.ts"],
    ]);
  });
});

describe("resolveRelativeModule", () => {
  it("resolves extensionless, index, and .js-to-.ts specifiers", () => {
    const files = new Set([
      "apps/api/src/a.ts",
      "apps/api/src/b.tsx",
      "apps/api/src/sub/index.ts",
    ]);
    expect(resolveRelativeModule("apps/api/src/a.ts", "./b", files)).toBe(
      "apps/api/src/b.tsx",
    );
    expect(resolveRelativeModule("apps/api/src/a.ts", "./sub", files)).toBe(
      "apps/api/src/sub/index.ts",
    );
    expect(resolveRelativeModule("apps/api/src/sub/index.ts", "../a.js", files)).toBe(
      "apps/api/src/a.ts",
    );
    expect(resolveRelativeModule("apps/api/src/a.ts", "effect", files)).toBeUndefined();
  });
});

describe("checkRelativeImportCycles", () => {
  it("passes when relative imports form a DAG", () => {
    const failures = checkRelativeImportCycles([
      { path: "packages/domains/notes/src/service.ts", content: 'import { x } from "./api";' },
      { path: "packages/domains/notes/src/api.ts", content: 'import { t } from "./schema";' },
      { path: "packages/domains/notes/src/schema.ts", content: "export const t = 1;" },
    ]);
    expect(failures).toEqual([]);
  });

  it("reports circular relative imports across static imports and re-exports", () => {
    const failures = checkRelativeImportCycles([
      { path: "apps/api/src/a.ts", content: 'import { b } from "./b"; export const a = b;' },
      { path: "apps/api/src/b.ts", content: 'export { a } from "./a"; export const b = 1;' },
    ]);
    expect(failures).toEqual([
      "Circular relative import cycle (2 files): apps/api/src/a.ts -> apps/api/src/b.ts -> apps/api/src/a.ts",
    ]);
  });
});

describe("checkFolderSprawl", () => {
  it("allows up to 25 non-test .ts/.tsx files and ignores test and .d.ts files", () => {
    const paths = [
      ...Array.from({ length: 25 }, (_, i) => `apps/web/src/components/ui/c${i}.ts`),
      ...Array.from({ length: 10 }, (_, i) => `apps/web/src/components/ui/c${i}.test.ts`),
      "apps/web/src/components/ui/types.d.ts",
    ];
    expect(checkFolderSprawl(paths)).toEqual([]);
  });

  it("flags directories with more than 25 non-test .ts/.tsx files", () => {
    const paths = Array.from(
      { length: 26 },
      (_, i) => `apps/web/src/components/ui/c${i}.ts`,
    );
    expect(checkFolderSprawl(paths)).toEqual([
      'Directory "apps/web/src/components/ui" has 26 non-test .ts/.tsx files (maximum 25). Group cohesive modules into subdirectories to avoid flat-folder sprawl.',
    ]);
  });
});
