import { expect, it } from "vitest";
import { operations } from "@tx-agent-kit/application";
import { operationExample } from "./operation-examples";
const operation = (id: string) => {
  const found = operations.find((op) => op.id === id);
  if (found === undefined) throw new Error(`No operation ${id}`);
  return found;
};
it("derives validated examples from required operation input fields", () => {
  expect(operationExample(operation("createWorkspace")).example).toEqual({
    tenantId: "ORG_ID",
    name: "example",
  });
  expect(
    operationExample(operation("listOrganizations")).example,
  ).toEqual({});
});
