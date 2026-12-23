import { readFile, writeFile } from "node:fs/promises";
import { domains as control } from "../drizzle.control.config";
import { domains as tenant } from "../drizzle.tenant.config";
import {
  migrationNames,
  migrationsFolder,
  planes,
} from "./postgres-migrations";
import { command } from "./process";
import { readTriggers, replaceTriggers, triggersOf } from "./triggers";

const domains = { control, tenant };
const created: string[] = [];
for (const plane of planes) {
  const file = (name: string) =>
    `${migrationsFolder(plane)}/${name}/migration.sql`;
  const generate = (...options: string[]) =>
    command("pnpm", [
      "exec",
      "drizzle-kit",
      "generate",
      "--config",
      `drizzle.${plane}.config.ts`,
      ...options,
    ]);
  const before = await migrationNames(plane);
  const added = async () =>
    (await migrationNames(plane)).filter((name) => !before.includes(name));
  const newest = before.at(-1);
  const installed = newest
    ? triggersOf(await readFile(file(newest), "utf8"))
    : "";
  const current = await readTriggers(domains[plane]);

  await generate(...(newest ? [] : ["--name", "init"]));
  // Drizzle sees no change when only trigger SQL was edited, so ask it for an empty migration.
  if (!(await added()).length && installed !== current)
    await generate("--custom", "--name", "triggers");
  for (const name of await added()) {
    const migration = await readFile(file(name), "utf8");
    await writeFile(file(name), replaceTriggers(migration, installed, current));
    created.push(file(name));
  }
}
if (process.argv.includes("--check") && created.length)
  throw new Error(
    `The database schema changed without a migration. Review and commit:\n${created.join("\n")}`,
  );
