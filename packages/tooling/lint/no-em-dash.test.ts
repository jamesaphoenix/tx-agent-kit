import { describe, expect, it } from "vitest";
import { checkNoEmDash } from "./no-em-dash";

const EM_DASH = "\u2014";

describe("checkNoEmDash", () => {
  it("allows hyphens, en dashes, and ordinary punctuation", () => {
    expect(
      checkNoEmDash(
        "docs/GUIDE.md",
        "Use a hyphen - comma, colon: or (parentheses) instead.\n",
      ),
    ).toEqual([]);
  });

  it("reports every line containing an em dash with file and 1-based line number", () => {
    const content = `line 1 ok\nline 2 ${EM_DASH} forbidden\nline 3 ok\nline 4 ${EM_DASH} also bad`;
    expect(checkNoEmDash("apps/api/src/index.ts", content)).toEqual([
      "apps/api/src/index.ts:2: em dash (\\u2014) is forbidden; use a hyphen, comma, colon, or parentheses instead.",
      "apps/api/src/index.ts:4: em dash (\\u2014) is forbidden; use a hyphen, comma, colon, or parentheses instead.",
    ]);
  });
});
