// Adds three domains to a fresh clone of the last commit and runs every check on the result.
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./process";

if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }))
  throw new Error("Commit your changes first: this checks the last commit.");

const domains = [
  ["fixture-notes", "organization", "title:text,priority:integer,published:boolean"],
  ["fixture-assets", "workspace", "title:text,priority:integer,published:boolean"],
  ["fixture-reports", "organization", "title:text"],
] as const;

const directory = await realpath(await mkdtemp(join(tmpdir(), "scaffold-")));
const pnpm = (...args: string[]) => command("pnpm", args, directory);
try {
  await command("git", ["clone", "--quiet", process.cwd(), directory]);
  await pnpm("install", "--prefer-offline", "--frozen-lockfile");
  for (const [name, scope, fields] of domains)
    await pnpm("scaffold:domain", name, "--scope", scope, "--fields", fields, "--no-generate");
  await pnpm("install", "--prefer-offline", "--no-frozen-lockfile");
  await pnpm("db:generate");
  await pnpm("type-check");
  await pnpm("lint");
  await pnpm(
    "vitest",
    "run",
    ...domains.flatMap(([name]) => [
      `packages/application/src/features/${name}/operations.integration.test.ts`,
      `apps/api/src/${name}.integration.test.ts`,
    ]),
  );
  console.log("Three new domains pass every check.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
