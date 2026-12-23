import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

export const planes = ["control", "tenant"] as const;
export type Plane = (typeof planes)[number];

export const migrationsFolder = (plane: Plane) =>
  `packages/db/migrations/postgres/${plane}`;

/** One plane's migrations, oldest first. */
export const migrationNames = async (
  plane: Plane,
  root = process.cwd(),
): Promise<ReadonlyArray<string>> => {
  const folder = join(root, migrationsFolder(plane));
  if (!existsSync(folder)) return [];
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
};

/** Applies every migration this database does not have yet, or none when one of them fails. */
export async function migratePostgres(
  connectionString: string,
  plane: Plane,
  root = process.cwd(),
) {
  const names = await migrationNames(plane, root);
  if (!names.length)
    throw new Error("Run pnpm db:generate before migrating Postgres");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(849021)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS tx_schema_migrations (name text PRIMARY KEY, plane text NOT NULL, hash text NOT NULL)",
    );
    const { rows: applied } = await client.query<{
      name: string;
      plane: string;
      hash: string;
    }>("SELECT name, plane, hash FROM tx_schema_migrations");
    if (applied.some((row) => row.plane !== plane))
      throw new Error(
        "Control and tenant migrations must use separate Postgres databases",
      );
    if (applied.length && !applied.some((row) => names.includes(row.name)))
      throw new Error(
        "This database was built from a different migration history. For local data, run pnpm cli dev reset --yes",
      );
    for (const name of names) {
      const sql = await readFile(
        join(root, migrationsFolder(plane), name, "migration.sql"),
        "utf8",
      );
      const hash = createHash("sha256").update(sql).digest("hex");
      const known = applied.find((row) => row.name === name);
      if (known && known.hash !== hash)
        throw new Error(`Applied migration changed: ${name}`);
      if (known) continue;
      await client.query(sql);
      await client.query(
        "INSERT INTO tx_schema_migrations (name, plane, hash) VALUES ($1, $2, $3)",
        [name, plane, hash],
      );
    }
    await client.query("COMMIT");
  } finally {
    // Postgres rolls back whatever was not committed when the connection ends.
    await client.end();
  }
}
