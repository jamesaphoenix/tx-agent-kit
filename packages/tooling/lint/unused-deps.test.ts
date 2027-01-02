import { describe, expect, it } from "vitest";
import {
  barePackageName,
  checkManifestUnusedDeps,
  collectReferencedPackages,
} from "./unused-deps";

describe("barePackageName", () => {
  it("extracts bare and scoped package names and ignores relative, alias, and node builtins", () => {
    expect(barePackageName("effect/http")).toBe("effect");
    expect(barePackageName("@domains/billing/api")).toBe("@domains/billing");
    expect(barePackageName("tw-animate-css")).toBe("tw-animate-css");
    expect(barePackageName("./local")).toBeUndefined();
    expect(barePackageName("@/components/ui/button")).toBeUndefined();
    expect(barePackageName("node:fs/promises")).toBeUndefined();
  });
});

describe("checkManifestUnusedDeps", () => {
  it("passes when every runtime dependency is referenced by TS or CSS files", () => {
    const failures = checkManifestUnusedDeps({
      manifestPath: "apps/web/package.json",
      dependencies: ["effect", "@tx-agent-kit/runtime", "tw-animate-css"],
      files: [
        {
          path: "apps/web/src/main.ts",
          content:
            'import { Effect } from "effect"; import { failure } from "@tx-agent-kit/runtime/errors";',
        },
        {
          path: "apps/web/src/style.css",
          content: '@import "tailwindcss";\n@import "tw-animate-css";\n',
        },
      ],
    });
    expect(failures).toEqual([]);
  });

  it("reports orphaned runtime dependencies not imported anywhere in the package", () => {
    const failures = checkManifestUnusedDeps({
      manifestPath: "apps/api/package.json",
      dependencies: ["effect", "stripe"],
      files: [
        {
          path: "apps/api/src/index.ts",
          content: 'import { Effect } from "effect"; export const x = Effect.void;',
        },
      ],
    });
    expect(failures).toEqual([
      'apps/api/package.json: unused runtime dependency "stripe". Remove it or move CLI/dev tools to devDependencies.',
    ]);
  });

  it("tracks CSS @import references separately from code files", () => {
    expect([
      ...collectReferencedPackages(
        "apps/web/src/style.css",
        '@import "tw-animate-css";\n@import "./tokens.css";',
      ),
    ]).toEqual(["tw-animate-css"]);
  });
});
