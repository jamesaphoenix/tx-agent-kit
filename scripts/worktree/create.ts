import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import { ensureWorktreeContext } from "./context";
import { ensureWorktreePostgres } from "./postgres";
import { command } from "../process";
const exec = promisify(execFile);
const arguments_ = process.argv.slice(2),
  flags = arguments_.filter((value) => value.startsWith("--"));
if (flags.some((flag) => flag !== "--no-setup"))
  throw new Error("Unknown worktree option");
const [branch, base = "HEAD"] = arguments_.filter(
  (value) => !value.startsWith("--"),
);
if (!branch || branch.startsWith("-"))
  throw new Error("Usage: pnpm worktree:create <branch> [base] [--no-setup]");
await exec("git", ["check-ref-format", "--branch", branch]);
const common = (
  await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"])
).stdout.trim();
const baseSha = (await exec("git", ["rev-parse", "--verify", `${base}^{commit}`])).stdout.trim();
const primary = dirname(common),
  parent = resolve(primary, ".worktrees");
await mkdir(parent, { recursive: true });
const destination = resolve(parent, branch.replaceAll("/", "-"));
if (dirname(destination) !== parent) throw new Error("Invalid worktree path");
await exec(
  "git",
  ["-C", primary, "worktree", "add", "-b", branch, destination, baseSha],
  { env: { ...process.env, ALLOW_RAW_GIT_WORKTREE_ADD: "1" } },
);
try {
  if (!flags.includes("--no-setup")) {
    await command("pnpm", ["install", "--frozen-lockfile"], destination);
    await ensureWorktreeContext(destination);
    await ensureWorktreePostgres(destination);
    await command("pnpm", ["cli", "dev", "seed", "--all"], destination);
  }
  console.log(destination);
} catch (error) {
  console.error(
    `Worktree retained at ${destination}. Resume with pnpm worktree setup ${branch}.`,
  );
  throw error;
}
