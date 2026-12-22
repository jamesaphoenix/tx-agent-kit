import { expect, it } from "vitest";
import { checkOperationPolicies } from "./operation-policy";
const operation = {
  id: "valid",
  command: "valid get",
  path: "/api/valid",
  method: "GET",
  access: "user" as const,
  effects: {
    readOnly: true,
    billable: false,
    destructive: false,
    idempotent: true,
  },
};
it("rejects ambiguous operation identities and unsafe effects", () => {
  expect(checkOperationPolicies([operation])).toEqual([]);
  expect(checkOperationPolicies([operation, operation])).toHaveLength(3);
  expect(
    checkOperationPolicies([
      {
        ...operation,
        id: "invalid scope",
        access: "public",
        effects: { ...operation.effects, billable: true, destructive: true },
        surfaces: { cli: "" },
      },
    ]),
  ).toHaveLength(4);
});

// The CLI asks for --yes, and MCP clients warn, only when an operation says it is destructive.
it("requires a delete to say that it is destructive", () => {
  const remove = {
    ...operation,
    method: "DELETE",
    effects: { ...operation.effects, readOnly: false },
  };
  expect(checkOperationPolicies([remove])).toEqual(["Delete must be declared destructive: valid"]);
  expect(
    checkOperationPolicies([{ ...remove, effects: { ...remove.effects, destructive: true } }]),
  ).toEqual([]);
});
