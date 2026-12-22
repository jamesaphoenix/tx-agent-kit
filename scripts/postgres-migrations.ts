import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";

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

export async function migratePostgres(
  connectionString: string,
  plane: Plane,
  root = process.cwd(),
) {
  const pool = new Pool({ connectionString, max: 1 });
  pool.on("error", () => {});
  try {
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query("SELECT pg_advisory_xact_lock(849021)");
      await connection.query(
        "CREATE TABLE IF NOT EXISTS tx_schema_migrations (name text PRIMARY KEY, plane text NOT NULL, hash text NOT NULL)",
      );
      const planes = await connection.query<{ plane: string }>(
        "SELECT DISTINCT plane FROM tx_schema_migrations",
      );
      if (planes.rows.some((row) => row.plane !== plane))
        throw new Error(
          "Control and tenant migrations must use separate Postgres databases",
        );
      const names = await migrationNames(plane, root);
      if (!names.length)
        throw new Error("Run pnpm db:generate before migrating Postgres");
      for (const name of names) {
        const sql = await readFile(
          join(root, migrationsFolder(plane), name, "migration.sql"),
          "utf8",
        );
        const hash = createHash("sha256").update(sql).digest("hex");
        const existing = await connection.query<{ hash: string }>(
          "SELECT hash FROM tx_schema_migrations WHERE name = $1",
          [name],
        );
        if (existing.rows[0]) {
          if (existing.rows[0].hash !== hash)
            throw new Error(`Applied migration changed: ${name}`);
          continue;
        }
        await connection.query(sql);
        await connection.query(
          "INSERT INTO tx_schema_migrations (name, plane, hash) VALUES ($1, $2, $3)",
          [name, plane, hash],
        );
      }
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  } finally {
    await pool.end().catch(() => {});
  }
}
