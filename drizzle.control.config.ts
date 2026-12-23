import { defineConfig } from "drizzle-kit";

/** Domains whose tables and triggers live in the control database. */
export const domains = [
  "feedback",
  "auth",
  "organization",
  "tenancy",
  "billing",
];

export default defineConfig({
  dialect: "postgresql",
  schema: domains.map(
    (domain) => `./packages/domains/${domain}/src/{schema,schema.internal}.ts`,
  ),
  out: "./packages/db/migrations/postgres/control",
});
