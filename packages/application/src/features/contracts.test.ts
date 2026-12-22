import { SchemaAST } from "effect";
import { describe, expect, it } from "vitest";
import { EdgeApi, operationCatalog } from "../api";
import { operations } from "../operations";

const endpoints = Object.values(EdgeApi.groups).flatMap((group) =>
  Object.values(group.endpoints).map((endpoint) => ({
    id: endpoint.identifier,
    group: group.identifier,
    method: endpoint.method,
    path: endpoint.path,
  })),
);

const summary = (item: {
  readonly id: string;
  readonly group: string;
  readonly method: string;
  readonly path: string;
}) => ({ id: item.id, group: item.group, method: item.method, path: item.path });

const byId = (a: { readonly id: string }, b: { readonly id: string }) =>
  a.id.localeCompare(b.id);

describe("feature contracts", () => {
  it("serves, lists and implements the same operations", () => {
    const listed = operationCatalog.map(summary).sort(byId);
    expect(new Set(listed.map((item) => item.id)).size).toBe(listed.length);
    expect([...endpoints].sort(byId)).toEqual(listed);
    expect(operations.map(summary).sort(byId)).toEqual(listed);
  });

  it.each(operationCatalog.map((item) => [item.id, item] as const))(
    "%s takes every parameter in its path as input",
    (id, item) => {
      const operation = operations.find((candidate) => candidate.id === id);
      const inPath = [...item.path.matchAll(/:(\w+)/g)].map((match) => match[1]);
      expect(Object.keys(operation?.input.fields ?? {})).toEqual(expect.arrayContaining(inPath));
    },
  );

  // These return every row they have. A list that keeps growing returns a page: use `listContract`.
  const completeLists = [
    "billingHistory",
    "emailPreferences",
    "getCapabilities",
    "getModules",
    "getSubscription",
    "listApiKeys",
    "listInvitations",
    "listWorkspaceMembers",
    "listWorkspaces",
  ];

  it.each(operations.map((item) => [item.id, item] as const))(
    "%s returns either every row or a page with the next cursor",
    (id, { input, output }) => {
      expect(SchemaAST.isArrays(output.ast)).toBe(completeLists.includes(id));
      const returned = SchemaAST.isObjects(output.ast)
        ? output.ast.propertySignatures.map(({ name }) => name)
        : [];
      expect(returned.includes("nextCursor")).toBe("cursor" in input.fields);
    },
  );
});
