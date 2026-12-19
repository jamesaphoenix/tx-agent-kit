// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { tenantLocations } from "./schema.internal";

export const tenantLocationsFactory = makeTableFactory(tenantLocations, {
  required: ["tenantId", "databaseId"],
});

export const createTenantLocationsFactory = tenantLocationsFactory.buildInsert;

export const testFactories = {
  tenant_locations: createTenantLocationsFactory,
};
