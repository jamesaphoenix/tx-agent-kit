import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema:
    "./packages/domains/{feedback,auth,organization,tenancy,billing}/src/{schema,schema.internal}.ts",
  out: "./packages/db/migrations/postgres/control",
});
