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

it("enforces structural code-quality and thin-route guardrails", () => {
  expect(config.rules).toMatchObject({
    "agent-kit/max-lines-per-function": "error",
    "agent-kit/cognitive-complexity": "error",
    "agent-kit/max-statements": "error",
    "agent-kit/max-mutable-bindings": "error",
    "agent-kit/max-imports": "error",
    "eslint/max-depth": ["error", 4],
    "eslint/max-nested-callbacks": ["error", 3],
    "eslint/max-params": ["error", 4],
    "eslint/complexity": ["error", 15],
    "eslint/no-nested-ternary": "error",
    "eslint/no-param-reassign": ["error", { props: true }],
  });
  expect(overridesOf(["eslint/no-restricted-imports"]).flatMap(({ files }) => files)).toContain(
    "apps/api/src/routes/**",
  );
});
