import { expect, it } from "vitest";
import { operationsById } from "@tx-agent-kit/application";
import { cliCatalog, coerceCliFieldValue, stringFieldNames } from "./catalog";
it("does not hide remote optional-module commands using local module configuration", () => {
  const operation = operationsById.createWorkspace;
  const remoteModule = { ...operation, module: "campaigns" };
  expect(cliCatalog([remoteModule])).toEqual([remoteModule]);
  expect(
    cliCatalog([
      { ...remoteModule, surfaces: { cli: "Browser-only administration" } },
    ]),
  ).toEqual([]);
});

// Only six id names were string-only, so `--run-id 123` or `--factory-id 2024` sent a number
// that the operation's string schema refused, and `--arm-id 007` lost its leading zeros.
it("keeps every id field a string while still coercing numeric fields", () => {
  for (const field of ["runId", "factoryId", "queueId", "armId", "organizationId", "id"]) {
    expect(coerceCliFieldValue(field, "007")).toBe("007");
    expect(coerceCliFieldValue(field, "2024")).toBe("2024");
  }
  expect(coerceCliFieldValue("limit", "25")).toBe(25);
  expect(coerceCliFieldValue("paid", "true")).toBe(true);
});

// Flag values were typed from their text alone, so a string field could not hold text that looks
// like JSON or a number: --evidence '[...]' sent an array and --evidence 42 a number, both refused.
it("keeps a value as text when the operation declares the field a string", () => {
  const strings = stringFieldNames(operationsById.reconcileNativeUsage);
  expect(strings.has("evidence")).toBe(true);
  expect(strings.has("actualCredits")).toBe(false);
  expect(coerceCliFieldValue("evidence", '[{"id":"hook"}]', strings)).toBe('[{"id":"hook"}]');
  expect(coerceCliFieldValue("evidence", "42", strings)).toBe("42");
  expect(coerceCliFieldValue("actualCredits", "80", strings)).toBe(80);
});
