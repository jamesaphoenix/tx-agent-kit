import { readdir, readFile, writeFile } from "node:fs/promises";
import { command } from "./process";

const list = async (plane: string) => {
  try {
    return await readdir(`packages/db/migrations/postgres/${plane}`);
  } catch {
    return [];
  }
};

for (const plane of ["control", "tenant"]) {
  const before = new Set(await list(plane));
  await command("pnpm", [
    "exec",
    "drizzle-kit",
    "generate",
    "--config",
    `drizzle.${plane}.config.ts`,
  ]);
  let invariants = await readFile(
    `packages/domains/${plane === "tenant" ? "credits" : "organization"}/invariants.postgres.sql`,
    "utf8",
  );
  if (plane === "tenant") {
    invariants +=
      "\n" +
      (await readFile(
        "packages/domains/outbox/invariants.postgres.sql",
        "utf8",
      ));
  }
  for (const directory of await list(plane)) {
    if (!before.has(directory)) {
      const path = `packages/db/migrations/postgres/${plane}/${directory}/migration.sql`;
      await writeFile(path, `${await readFile(path, "utf8")}\n${invariants}`);
    }
  }
}
