// Applies the migrations that a database does not have yet.
//   pnpm db:migrate:local      this checkout's own schemas
//   pnpm db:migrate staging    the databases that POSTGRES_*_URL point to (docs/DATABASE.md)
import { readDatabaseUrls, type DatabaseUrls } from "@tx-agent-kit/runtime";
import { migratePostgres } from "./postgres-migrations";

const target = process.argv[2];

const findDatabases = async (): Promise<DatabaseUrls> => {
  if (target === "local") {
    // The image that staging and prod run has no local tooling, so this cannot be a normal import.
    const { ensureWorktreeDatabase } = await import("@tx-agent-kit/local-runtime");
    return (await ensureWorktreeDatabase(process.cwd())).urls;
  }
  if (target !== "staging" && target !== "prod")
    throw new Error("Choose what to migrate: local, staging or prod.");
  if (process.env.ENVIRONMENT && process.env.ENVIRONMENT !== target)
    throw new Error(`These are the databases of ${process.env.ENVIRONMENT}, not ${target}.`);
  return readDatabaseUrls();
};

const databases = await findDatabases();
await migratePostgres(databases.CONTROL_DB, "control");
await migratePostgres(databases.SHARD_0, "tenant");
await migratePostgres(databases.SHARD_1, "tenant");
console.log(`Every database of ${target} has the latest migrations.`);
