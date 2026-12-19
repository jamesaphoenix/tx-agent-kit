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
