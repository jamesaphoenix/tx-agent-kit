import { expect, it } from "vitest";
import { operationsById } from "@tx-agent-kit/application";
import { cliCatalog } from "./catalog";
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
