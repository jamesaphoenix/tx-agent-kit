import { describe, expect, it } from "vitest";
import { domains as control } from "../drizzle.control.config";
import { domains as tenant } from "../drizzle.tenant.config";
import { readTriggers, replaceTriggers, triggersOf } from "./triggers";

const guard = (name: string) =>
  `CREATE TRIGGER ${name} BEFORE UPDATE OR DELETE ON ledger FOR EACH ROW EXECUTE FUNCTION immutable();\n`;

describe("migration triggers", () => {
  it("drops what the previous migration installed and ends with the current triggers", () => {
    const first = replaceTriggers(
      "CREATE TABLE ledger();",
      "",
      guard("a") + guard("b"),
    );
    expect(triggersOf(first)).toBe(guard("a") + guard("b"));

    // `a` was deleted from its domain, so nothing after this migration may still install it.
    const second = replaceTriggers("SELECT 1;", triggersOf(first), guard("b"));
    expect(second).toMatch(
      /^DROP TRIGGER IF EXISTS a ON ledger;\nDROP TRIGGER IF EXISTS b ON ledger;\nSELECT 1;\n/,
    );
    expect(triggersOf(second)).toBe(guard("b"));
  });

  it("drops the last trigger of a database that no longer has any", () => {
    const first = replaceTriggers("CREATE TABLE ledger();", "", guard("a"));
    const second = replaceTriggers("SELECT 1;", triggersOf(first), "");

    expect(second).toBe("DROP TRIGGER IF EXISTS a ON ledger;\nSELECT 1;");
    expect(triggersOf(second)).toBe("");
  });

  it("recognizes every trigger that the domains define", async () => {
    const triggers = await readTriggers([...control, ...tenant]);
    const defined = triggers.match(
      /\bTRIGGER\s+\w+\s+(?:BEFORE|AFTER|INSTEAD)\b/gi,
    );
    const dropped = replaceTriggers("", triggers, "").match(/^DROP TRIGGER/gm);

    expect(defined?.length).toBeGreaterThan(0);
    expect(dropped).toHaveLength(defined?.length ?? 0);
  });
});
