import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { parseArgs } from "node:util";
import { Stryker } from "@stryker-mutator/core";
import { decodeFloors, filesBelowFloor, weakenedFloors } from "./mutation-floors";

const LIST = "mutation.floors.json";
const { values } = parseArgs({ options: { base: { type: "string" } } });
const git = (...args: readonly string[]) => execFileSync("git", args, { encoding: "utf8" });

const floors = decodeFloors(readFileSync(LIST, "utf8"));
const problems: string[] = [];

// `--base <commit>`, used by pull requests: the list may not be weaker than it was there.
// git ls-tree prints nothing when that commit had no list yet, and fails when it does not exist.
if (values.base && git("ls-tree", "--name-only", values.base, LIST))
  problems.push(
    ...weakenedFloors(decodeFloors(git("show", `${values.base}:${LIST}`)), floors, existsSync),
  );

// Settings: stryker.config.mjs.
const mutants = await new Stryker({}).runMutationTest();
problems.push(
  ...filesBelowFloor(
    floors,
    mutants.map(({ fileName, status }) => ({ fileName: relative(process.cwd(), fileName), status })),
  ),
);

if (problems.length > 0) {
  process.stderr.write(`Mutation tests failed:\n${problems.map((line) => `- ${line}\n`).join("")}`);
  process.exitCode = 1;
}
