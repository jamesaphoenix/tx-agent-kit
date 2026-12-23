import { defineConfig } from "drizzle-kit";

/** Domains whose tables and triggers live in every tenant shard. */
export const domains = [
  "automation",
  "credits",
  "feature-board",
  "outbox",
  "audit",
  "email",
  "native-jobs",
];

export default defineConfig({
  dialect: "postgresql",
  schema: domains.map(
    (domain) => `./packages/domains/${domain}/src/{schema,schema.internal}.ts`,
  ),
  out: "./packages/db/migrations/postgres/tenant",
});
