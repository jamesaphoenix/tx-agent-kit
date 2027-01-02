import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const config = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../.oxlintrc.json"), "utf8"),
);

/** The overrides that change one of these rules for some files. */
const overridesOf = (names: ReadonlyArray<string>): ReadonlyArray<{ files: string[] }> =>
  config.overrides.filter((override: { rules: object }) =>
    names.some((name) => name in override.rules),
  );

it("has no exceptions to the rules about types, data and errors", () => {
  const absolute = {
    "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
    "typescript/no-non-null-assertion": "error",
    "typescript/no-explicit-any": "error",
    "agent-kit/no-unknown": "error",
    "agent-kit/no-type-escapes": "error",
    "agent-kit/schema-decoders": "error",
    "agent-kit/no-raw-sql": "error",
    "agent-kit/no-swallowed-errors": "error",
    "eslint/preserve-caught-error": "error",
  };
  expect(config.rules).toMatchObject(absolute);
  expect(overridesOf(Object.keys(absolute))).toEqual([]);
});

// These need type information; without `typeAware` Oxlint skips them and still passes.
it("rejects hidden any in every production file", () => {
  expect(config.options).toEqual({ typeAware: true });
  const unsafe = ["argument", "assignment", "call", "member-access", "return"].map(
    (name) => `typescript/no-unsafe-${name}`,
  );
  expect(config.rules).toMatchObject(Object.fromEntries(unsafe.map((name) => [name, "error"])));
  expect(overridesOf(unsafe).flatMap(({ files }) => files)).toEqual([
    "**/*.test.ts",
    "**/*.mjs",
    "**/*.cjs",
    "**/*.js",
  ]);
});

it("enforces structural code-quality, hygiene, security, and anti-test-gaming guardrails", () => {
  expect(config.plugins).toEqual(
    expect.arrayContaining(["typescript", "unicorn", "oxc", "import", "vitest"]),
  );
  expect(config.rules).toMatchObject({
    "agent-kit/max-lines-per-function": "error",
    "agent-kit/cognitive-complexity": "error",
    "agent-kit/max-statements": "error",
    "agent-kit/max-mutable-bindings": "error",
    "agent-kit/max-imports": "error",
    "agent-kit/no-module-mutable-state": "error",
    "agent-kit/no-unvalidated-fetch": "error",
    "agent-kit/tenant-query-scoping": "error",
    "eslint/eqeqeq": ["error", "always", { null: "ignore" }],
    "eslint/prefer-const": "error",
    "eslint/array-callback-return": "error",
    "eslint/no-unreachable-loop": "error",
    "eslint/no-self-compare": "error",
    "eslint/no-var": "error",
    "eslint/no-implied-eval": "error",
    "eslint/no-new-func": "error",
    "eslint/no-unmodified-loop-condition": "error",
    "eslint/max-depth": ["error", 4],
    "eslint/max-nested-callbacks": ["error", 3],
    "eslint/max-params": ["error", 4],
    "eslint/complexity": ["error", 15],
    "eslint/no-nested-ternary": "error",
    "eslint/no-param-reassign": ["error", { props: true }],
    "oxc/no-accumulating-spread": "error",
    "oxc/branches-sharing-code": "error",
    "oxc/misrefactored-assign-op": "error",
    "import/no-self-import": "error",
    "import/no-mutable-exports": "error",
    "import/no-duplicates": "error",
    "unicorn/no-document-cookie": "error",
    "typescript/no-misused-promises": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],
    "typescript/return-await": ["error", "in-try-catch"],
  });
  expect(overridesOf(["eslint/no-restricted-imports"]).flatMap(({ files }) => files)).toContain(
    "apps/api/src/routes/**",
  );
  expect(overridesOf(["vitest/no-focused-tests"]).flatMap(({ files }) => files)).toEqual(
    expect.arrayContaining(["**/*.test.ts", "**/*.test.tsx"]),
  );
});
