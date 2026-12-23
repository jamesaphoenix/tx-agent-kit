import { getTableConfig } from "@tx-agent-kit/runtime/schema";
import { expect, it } from "vitest";
import { tenantSchema } from "./tenant";

it("declares every table of the tenant shards with `tenantTable`", () => {
  const unprotected = Object.values(tenantSchema)
    .map((table) => getTableConfig(table))
    .filter(({ policies }) => !policies.some(({ name }) => name === "tenant_isolation"))
    .map(({ name }) => name);
  expect(unprotected).toEqual([]);
});
