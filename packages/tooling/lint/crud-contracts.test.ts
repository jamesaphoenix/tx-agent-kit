import { expect, it } from "vitest";
import { checkCrudContracts } from "./crud-contracts";

const resource = {
  name: "notes",
  operations: {
    list: "notes_list",
    get: "notes_get",
    create: "notes_create",
    update: "notes_update",
    remove: "notes_remove",
  },
};
const operations = [
  { id: "notes_list", method: "GET" },
  { id: "notes_get", method: "GET" },
  { id: "notes_create", method: "POST" },
  { id: "notes_update", method: "PATCH" },
  { id: "notes_remove", method: "DELETE" },
];

it("requires complete, registered CRUD operations and ignores business operations", () => {
  expect(checkCrudContracts(operations, [resource])).toEqual([]);
  expect(checkCrudContracts([{ id: "createFeature", method: "POST" }], [])).toEqual([]);
  expect(checkCrudContracts(operations.slice(1), [resource])).toEqual([
    "notes: missing CRUD list operation notes_list",
  ]);
  expect(checkCrudContracts(operations, [])).toContain(
    "notes_list: CRUD operation has no resource registration",
  );
  expect(
    checkCrudContracts([{ id: "notes_list", method: "POST" }, ...operations.slice(1)], [resource]),
  ).toEqual(["notes.list: expected GET"]);
  expect(
    checkCrudContracts(operations, [
      { ...resource, operations: { ...resource.operations, get: "notes_list" } },
    ]),
  ).toEqual([
    "notes.get: notes_list is not named for its action",
    "notes_get: CRUD operation has no resource registration",
  ]);
});
