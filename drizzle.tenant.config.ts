import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema:
    "./packages/domains/{automation,credits,feature-board,outbox,audit,email,native-jobs}/src/{schema,schema.internal}.ts",
  out: "./packages/db/migrations/postgres/tenant",
});
