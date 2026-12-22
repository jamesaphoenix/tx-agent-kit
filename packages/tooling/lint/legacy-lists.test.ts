import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const config = JSON.parse(readFileSync(resolve(root, ".oxlintrc.json"), "utf8"));
const legacyOption = (rule: string): ReadonlyArray<string> => config.rules[rule]?.[1]?.legacy ?? [];

const ASSERTION_RULES = {
  "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
  "typescript/no-non-null-assertion": "error",
  "typescript/no-explicit-any": "error",
};
// The override that switches the assertion rules off for the few reviewed files that need it.
const assertionLegacy: ReadonlyArray<string> =
  config.overrides.find(
    (override: { rules?: Record<string, string> }) =>
      override.rules?.["typescript/consistent-type-assertions"] === "off",
  )?.files ?? [];

/** The listed files that break the rules once their exemption is taken away. */
const flagged = (rules: object, files: ReadonlyArray<string>): ReadonlySet<string> => {
  const dir = mkdtempSync(join(tmpdir(), "lint-legacy-"));
  try {
    const strict = join(dir, "strict.json");
    writeFileSync(
      strict,
      JSON.stringify({ jsPlugins: [resolve(import.meta.dirname, "plugin.mjs")], rules }),
    );
    const { stdout } = spawnSync(
      resolve(root, "node_modules/.bin/oxlint"),
      ["-c", strict, "-f", "unix", ...files],
      { cwd: root, encoding: "utf8" },
    );
    return new Set(stdout.split("\n").map((line) => line.split(":")[0] ?? ""));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

it("keeps the type-assertion rules on for everything else", () => {
  expect(config.rules).toMatchObject(ASSERTION_RULES);
});

// These need type information; without `typeAware` Oxlint skips them and still passes.
it("rejects hidden any in every production file", () => {
  expect(config.options).toEqual({ typeAware: true });
  const unsafe = ["argument", "assignment", "call", "member-access", "return"].map(
    (name) => `typescript/no-unsafe-${name}`,
  );
  expect(config.rules).toMatchObject(
    Object.fromEntries(unsafe.map((rule) => [rule, "error"])),
  );
  const exempt = config.overrides
    .filter((override: { rules: Record<string, string> }) =>
      unsafe.some((rule) => override.rules[rule] === "off"),
    )
    .flatMap((override: { files: ReadonlyArray<string> }) => override.files);
  expect(exempt).toEqual(["**/*.test.ts", "**/*.mjs", "**/*.cjs", "**/*.js", "packages/runtime/src/testing.ts"]);
});

// A legacy list may only shrink: a file that was fixed or deleted must leave it, so nothing new
// can hide behind the exemption.
describe.each([
  { name: "type assertions", rules: ASSERTION_RULES, legacy: assertionLegacy },
  ...["agent-kit/no-raw-sql", "agent-kit/no-type-escapes", "agent-kit/schema-decoders"].map((rule) => ({
    name: rule,
    rules: { [rule]: "error" },
    legacy: legacyOption(rule),
  })),
])("$name legacy list", ({ rules, legacy }) => {
  it("names only files that exist and still need the exemption", () => {
    const missing = legacy.filter((path) => !existsSync(resolve(root, path)));
    expect(missing, "deleted: remove from the legacy list").toEqual([]);
    const offending = legacy.length > 0 ? flagged(rules, legacy) : new Set<string>();
    const fixed = legacy.filter((path) => !offending.has(path));
    expect(fixed, "already fixed: remove from the legacy list").toEqual([]);
  });
});
