import { expect, it } from "vitest";
import { operations } from "@tx-agent-kit/application";
import { operationExample } from "./operation-examples";
it("derives validated examples from required operation input fields", () => {
  const operation = operations.find((op) => op.id === "createWorkspace")!;
  expect(operationExample(operation).example).toEqual({
    tenantId: "ORG_ID",
    name: "example",
  });
  expect(
    operationExample(operations.find((op) => op.id === "listOrganizations")!)
      .example,
  ).toEqual({});
});
