import {
  configureLocalPostgres,
  postgresBindings,
  resolvePostgresConnections,
} from "./postgres-connections";
import { migratePostgres } from "./postgres-migrations";

const rawTarget = process.argv[2] ?? "local";
if (rawTarget !== "local" && rawTarget !== "staging" && rawTarget !== "prod") {
  throw new Error("Expected local, staging or prod");
}

if (rawTarget === "local") {
  await configureLocalPostgres(process.cwd());
}

// Validate all three bindings and enforce control/tenant plane separation BEFORE running any migration.
const connections = resolvePostgresConnections();

for (const binding of postgresBindings) {
  await migratePostgres(
    connections[binding],
    binding === "CONTROL_DB" ? "control" : "tenant",
  );
  console.log(`Applied Postgres migrations: ${binding} (${rawTarget})`);
}
