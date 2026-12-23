import { expect, it } from "vitest";
import { operationsById } from "@tx-agent-kit/application";
import { cliCatalog, flagValue } from "./catalog";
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

it("reads a flag as the type of its field", () => {
  const { listFeatures, reconcileNativeUsage } = operationsById;
  // Text stays text, whatever it looks like: a leading zero must not get lost.
  for (const text of ["42", "007", "true", "null", '[{"id":"hook"}]'])
    expect(flagValue(reconcileNativeUsage, "evidence", text)).toBe(text);
  expect(flagValue(listFeatures, "cursor", "2024")).toBe("2024");

  expect(flagValue(reconcileNativeUsage, "actualCredits", "80")).toBe(80);
  expect(flagValue(listFeatures, "includeTotal", "true")).toBe(true);
  expect(flagValue(listFeatures, "filters", '{"status":{"eq":"open"}}')).toEqual({
    status: { eq: "open" },
  });
  // The operation itself refuses what does not fit, so people see what they typed.
  expect(flagValue(reconcileNativeUsage, "actualCredits", "many")).toBe("many");
  expect(flagValue(listFeatures, "unknown", "many")).toBe("many");
});
