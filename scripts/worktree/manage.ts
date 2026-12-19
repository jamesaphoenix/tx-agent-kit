import { command } from "../process";
import { ensureWorktreeContext } from "./context";
import { ensureWorktreePostgres } from "./postgres";
import {
  stopWorktree,
  listWorktrees,
  managedWorktree,
  removeWorktree,
  verifyWorktree,
} from "./lifecycle";
const [action, ...rest] = process.argv.slice(2),
  branch = rest[0] && !rest[0].startsWith("-") ? rest[0] : undefined,
  flags = branch ? rest.slice(1) : rest,
  root = process.cwd();
const allowed =
  action === "remove"
    ? flags.every(
        (flag) =>
          flag === "--json" ||
          flag === "--yes" ||
          flag.startsWith("--merged-into="),
      )
    : flags.every((flag) => flag === "--json");
if (!allowed) throw new Error("Unknown worktree option");
let result: object;
switch (action) {
  case "list":
    result = await listWorktrees(root);
    break;
  case "stop":
    result = await stopWorktree(root, branch);
    break;
  case "verify":
    result = await verifyWorktree(root, branch);
    break;
  case "setup": {
    const entry = await managedWorktree(root, branch);
    await command("pnpm", ["install", "--frozen-lockfile"], entry.path, true);
    await ensureWorktreeContext(entry.path);
    await ensureWorktreePostgres(entry.path);
    await command("pnpm", ["cli", "dev", "seed", "--all"], entry.path, true);
    result = { path: entry.path, ready: true };
    break;
  }
  case "remove": {
    if (!branch) throw new Error("A branch name is required");
    if (
      flags.some(
        (flag) =>
          !flag.startsWith("--merged-into=") &&
          flag !== "--yes" &&
          flag !== "--json",
      )
    )
      throw new Error("Unknown worktree removal option");
    const mergedInto = flags
      .find((flag) => flag.startsWith("--merged-into="))
      ?.slice(14);
    result = await removeWorktree(root, branch, {
      yes: flags.includes("--yes"),
      ...(mergedInto !== undefined ? { mergedInto } : {}),
    });
    break;
  }
  default:
    throw new Error(
      "Usage: pnpm worktree list|setup|verify|stop|remove [branch] [--yes] [--merged-into=main]",
    );
}
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
