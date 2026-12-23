import { lock } from "proper-lockfile";
import { execFile, type ExecFileException } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  activeRuntime,
  causeCode,
  isWorktreeInUse,
  publicWorktreeContext,
  readWorktreeContext,
  removeWorktreeDatabase,
  withSharedLock,
  worktreeSuffix,
} from "@tx-agent-kit/local-runtime";
import { unregisterWorktree } from "./infra";
const exec = promisify(execFile);
export const git = async (root: string, args: readonly string[]) =>
  (await exec("git", ["-C", root, ...args])).stdout.trim();
export const primaryRoot = async (root = process.cwd()) =>
  dirname(
    await git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]),
  );
async function resolveIfExists(path: string) {
  return realpath(path).catch((error: Error) => {
    if (causeCode(error) === "ENOENT") return resolve(path);
    throw error;
  });
}
async function managedWorktreeParents(primary: string) {
  const repoName = basename(primary),
    t3Home = process.env.T3CODE_HOME || join(homedir(), ".t3"),
    candidates = [
      join(primary, ".worktrees"),
      join(primary, ".claude", "worktrees"),
      join(t3Home, "worktrees", repoName),
    ];
  if (process.env.T3CODE_WORKTREES_DIR)
    candidates.push(join(process.env.T3CODE_WORKTREES_DIR, repoName));
  return new Set(await Promise.all(candidates.map(resolveIfExists)));
}
export async function listWorktrees(root: string) {
  const primary = await primaryRoot(root),
    parents = await managedWorktreeParents(primary),
    raw = await git(primary, ["worktree", "list", "--porcelain"]);
  return raw
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n"),
        path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
      return {
        path: path ?? "",
        branch: lines
          .find((line) => line.startsWith("branch refs/heads/"))
          ?.slice(18),
        head: lines.find((line) => line.startsWith("HEAD "))?.slice(5),
        managed: Boolean(
          path && path !== primary && parents.has(dirname(path)),
        ),
      };
    })
    .filter((entry) => entry.path);
}
export async function managedWorktree(root: string, branch?: string) {
  if (branch?.startsWith("-")) throw new Error("A branch name is required");
  const worktrees = await listWorktrees(root);
  let worktree;
  if (branch) {
    worktree = worktrees.find((entry) => entry.branch === branch);
  } else {
    const current = await realpath(
      await git(root, ["rev-parse", "--show-toplevel"]),
    );
    worktree = worktrees.find((entry) => entry.path === current);
  }
  if (!worktree?.managed)
    throw new Error(
      "Only registered worktrees inside a managed worktrees directory (.worktrees, .claude/worktrees, or T3 worktrees) are managed",
    );
  if ((await realpath(worktree.path)) !== worktree.path)
    throw new Error("Refusing symlinked worktree path");
  return worktree;
}
export async function verifyWorktree(root: string, branch?: string) {
  const entry = await managedWorktree(root, branch);
  const context = await readWorktreeContext(entry.path);
  return {
    ...entry,
    resources: context ? publicWorktreeContext(context) : null,
    dirty: Boolean(await git(entry.path, ["status", "--porcelain"])),
    runtime: (await activeRuntime(entry.path)) ?? null,
  };
}
export async function removeWorktree(
  root: string,
  branch: string,
  options: { yes: boolean; mergedInto?: string },
) {
  const primary = await primaryRoot(root),
    entry = await managedWorktree(primary, branch),
    base = options.mergedInto ?? "main";
  if (base.startsWith("-")) throw new Error("Invalid merge target");
  if (
    resolve(process.cwd()) === entry.path ||
    resolve(process.cwd()).startsWith(entry.path + "/")
  )
    throw new Error(
      "Run removal from the primary repository or another checkout",
    );
  if (await git(entry.path, ["status", "--porcelain"]))
    throw new Error("Refusing to remove dirty worktree");
  const head = entry.head;
  if (head === undefined) throw new Error("Worktree has no HEAD; checkout retained");
  await git(primary, ["merge-base", "--is-ancestor", head, base]).catch(
    (error: ExecFileException) => {
      throw error.code === 1 ? new Error(`Worktree is not merged into ${base}`) : error;
    },
  );
  if (await isWorktreeInUse(entry.path))
    throw new Error(
      "Stop pnpm dev and every other command in the worktree before removal",
    );
  const state = join(entry.path, "state");
  const archive = join(
    primary,
    "state/worktree-archives",
    `${branch.replaceAll("/", "-")}-${head.slice(0, 12)}`,
  );
  const result = { ...entry, mergedInto: base, archive, removed: options.yes };
  if (!options.yes) return result;
  return withSharedLock(
    primary,
    `remove-${worktreeSuffix(entry.path)}`,
    async () => {
      await mkdir(state, { recursive: true, mode: 0o700 });
      const context = await readWorktreeContext(entry.path);
      const release = await lock(state, { realpath: false, retries: 0 });
      let released = false;
      try {
        await writeFile(
          join(state, "removing.json"),
          JSON.stringify({ root: entry.path, head }),
          { mode: 0o600 },
        );
        // Retain diagnostic artifacts, never copy local credentials, database files or unrelated state.
        await mkdir(archive, { recursive: true, mode: 0o700 });
        for (const directory of ["commands", "http-vcr", "evidence"]) {
          await cp(join(state, directory), join(archive, directory), {
            recursive: true,
          }).catch((error) => {
            if (causeCode(error) !== "ENOENT") throw error;
          });
        }
        await removeWorktreeDatabase(entry.path);
        if ((await git(entry.path, ["rev-parse", "HEAD"])) !== head)
          throw new Error(
            "Worktree HEAD changed during removal; checkout retained",
          );
        // Git can take many seconds deleting node_modules. Do not leave a heartbeat inside the deleted tree.
        await release();
        released = true;
        await git(primary, ["worktree", "remove", entry.path]);
        if (context) await unregisterWorktree(primary, context);
        await git(primary, [
          "update-ref",
          "-d",
          `refs/heads/${branch}`,
          head,
        ]);
        return result;
      } finally {
        if (!released)
          await release().catch((error) => {
            if (causeCode(error) !== "ENOENT") throw error;
          });
      }
    },
  );
}

/** Stops the worktree's `pnpm dev`, once its command and folder prove that the process is that. */
export async function stopWorktree(root: string, branch?: string) {
  const { path } = await managedWorktree(root, branch);
  const runtime = await activeRuntime(path);
  if (!runtime) return { path, stopped: [] };
  const pid = String(runtime.pid);
  const command = (await exec("ps", ["-p", pid, "-o", "command="])).stdout;
  const cwd = (await exec("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"])).stdout
    .split("\n")
    .find((line) => line.startsWith("n"))
    ?.slice(1);
  if (
    !command.includes("scripts/dev.ts") ||
    !cwd ||
    (await realpath(cwd)) !== (await realpath(path))
  )
    throw new Error("Runtime ownership could not be proven; stop it manually");
  process.kill(runtime.pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  // It takes back its own note first, and its servers close after that.
  while (await isWorktreeInUse(path)) {
    if (Date.now() > deadline)
      throw new Error("Runtime is still shutting down; worktree retained");
    await new Promise((done) => setTimeout(done, 100));
  }
  return { path, stopped: [runtime.pid] };
}
