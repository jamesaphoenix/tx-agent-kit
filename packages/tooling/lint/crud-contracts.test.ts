import { expect, it } from "vitest";
import { checkCrudContracts } from "./crud-contracts";
const resource = {name:"notes",operations:{list:"list",get:"get",create:"create",update:"update",remove:"remove"}};
const operations = Object.entries({list:"GET",get:"GET",create:"POST",update:"PATCH",remove:"DELETE"}).map(([id,method])=>({id,method,kind:"crud",resource:"notes",action:id}));
it("requires complete, explicitly registered CRUD operations without constraining custom resources", () => {
  expect(checkCrudContracts(operations,[resource])).toEqual([]);
  expect(checkCrudContracts(operations.slice(1),[resource])).toContain("notes: missing CRUD list operation list");
  expect(checkCrudContracts(operations,[])).toContain("list: CRUD operation has no resource registration");
  expect(checkCrudContracts([{...operations[0],kind:"custom"}],[])).toEqual([]);
  expect(checkCrudContracts([{...operations[0],method:"POST"},...operations.slice(1)],[resource])).toContain("notes.list: expected GET");
});
