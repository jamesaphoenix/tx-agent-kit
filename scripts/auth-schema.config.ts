import { controlTables } from "@domains/organization";
import { createAuth } from "@tx-agent-kit/application";

/** Better Auth's own command line reads this to generate the tables. It never opens a database. */
export const auth = createAuth({
  schemaOnly: "sqlite",
  organizationSchema: controlTables,
  secret: "offline-schema-generation-not-a-runtime-secret",
  baseURL: "http://localhost:3310",
});
