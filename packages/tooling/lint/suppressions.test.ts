import { describe, expect, it } from "vitest";
import { checkSuppressions } from "./suppressions";

const source = "packages/domains/notes/src/service.ts";
const test = "packages/domains/notes/src/service.test.ts";
// Assembled so that this file does not contain the directives it checks for.
const ts = (name: string) => ["@ts", name].join("-");
const off = (tool: string, suffix = "") => [tool, `disable${suffix}`].join("-");
const unmutated = (scope: string) => ["Stryker", "disable", scope].join(" ");

describe("checkSuppressions", () => {
  it.each([
    `// ${ts("ignore")}`,
    `// ${ts("nocheck")}`,
    `/// ${ts("ignore")}`,
    `/* ${ts("ignore")} */`,
    `/*\n * ${ts("ignore")} */`,
    `// ${ts("expect-error")} a reason does not help in production code`,
    `// ${off("oxlint", "-next-line")} typescript/no-explicit-any`,
    `// ${off("eslint", "-line")}`,
    `/* ${off("eslint")} */`,
    `/*\n${off("oxlint")} */`,
    `const x = 1; // ${off("oxlint", "-line")}`,
    `// ${off("oxlint", "-next-line")} agent-kit/domain-schema -- fixture`,
  ])("rejects %j in production code", (comment) => {
    expect(checkSuppressions(source, `${comment}\nexport {};\n`)).toHaveLength(1);
  });

  it("names the line and the directive", () => {
    expect(checkSuppressions(source, `const a = 1;\n// ${ts("ignore")}\n`)).toEqual([
      expect.stringContaining(`${source}:2: ${ts("ignore")} is forbidden`),
    ]);
  });

  it("lets a test prove a type is rejected, with a reason", () => {
    expect(
      checkSuppressions(test, `// ${ts("expect-error")} -- missing required tenantId\n`),
    ).toEqual([]);
    expect(checkSuppressions(test, `// ${ts("expect-error")}\n`)).toHaveLength(1);
  });

  it("lets a test switch off only the table-fixture rule", () => {
    const next = off("oxlint", "-next-line");
    expect(
      checkSuppressions(test, `// ${next} agent-kit/domain-schema -- test-only table fixture\n`),
    ).toEqual([]);
    expect(checkSuppressions(test, `// ${next} agent-kit/domain-schema\n`)).toHaveLength(1);
    expect(
      checkSuppressions(test, `// ${next} typescript/no-explicit-any -- because\n`),
    ).toHaveLength(1);
    expect(checkSuppressions(test, `/* ${off("eslint")} */\n`)).toHaveLength(1);
  });

  it.each([
    `// ${unmutated("next-line all")}`,
    `/* ${unmutated("all")} */`,
    `// ${unmutated("next-line EqualityOperator: a reason does not help")}`,
  ])("rejects %j, which hides a rule that no test checks", (comment) => {
    expect(checkSuppressions(source, `${comment}\nexport {};\n`)).toEqual([
      expect.stringContaining("is forbidden; add the missing test instead"),
    ]);
  });

  it("rejects nested lint configuration and allows ordinary comments", () => {
    expect(checkSuppressions("apps/web/.oxlintrc.json", "{}")).toHaveLength(1);
    expect(checkSuppressions(source, "// Explains why ts ignores this.\n")).toEqual([]);
  });
});
