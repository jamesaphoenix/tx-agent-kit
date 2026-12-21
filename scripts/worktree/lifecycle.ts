import { lock } from "proper-lockfile";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { activeRuntime, worktreeSuffix } from "@tx-agent-kit/local-runtime";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import { assertNativeStopped, decodePidFile } from "../native-runtime-lock";
import { stopWorktreePostgres, removeWorktreePostgres } from "./postgres";
import {
  readWorktreeContext,
  publicWorktreeContext,
  withSharedLock,
} from "./context";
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
  return realpath(path).catch(() => resolve(path));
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
    () => {
      throw new Error(`Worktree is not merged into ${base}`);
    },
  );
  if (await activeRuntime(entry.path))
    throw new Error("Stop the worktree development runtime before removal");
  const state = join(entry.path, "state");
  await assertNativeStopped(entry.path).catch((error) => {
    if (causeCode(error) !== "ENOENT") throw error;
  });
  for (const path of [
    join(entry.path, "state.lock"),
    join(state, "postgres.lock"),
  ]) {
    const { access } = await import("node:fs/promises");
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      throw new Error(
        "Worktree has a runtime/setup lock; stop its owner before removal",
      );
  }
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
        await removeWorktreePostgres(entry.path);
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

/** Stop only registered runtimes whose process command AND cwd prove ownership. */
export async function stopWorktree(root: string, branch?: string) {
  const entry = await managedWorktree(root, branch),
    { readdir, readFile } = await import("node:fs/promises");
  const runtime = await activeRuntime(entry.path),
    pids = new Set<number>(runtime ? [runtime.pid] : []);
  for (const file of await readdir(join(entry.path, "state")).catch(() => []))
    if (/^native-\d+\.json$/.test(file))
      pids.add(
        decodePidFile(await readFile(join(entry.path, "state", file), "utf8")).pid,
      );
  const verified: number[] = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 1)
      throw new Error("Invalid runtime pid");
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (causeCode(error) === "ESRCH") continue;
      throw error;
    }
    const command = (await exec("ps", ["-p", String(pid), "-o", "command="]))
      .stdout;
    const cwd = (
      await exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"])
    ).stdout
      .split("\n")
      .find((line) => line.startsWith("n"))
      ?.slice(1);
    if (
      !/scripts\/dev\.ts|apps\/worker\/src\/(index|worker|dispatcher)\.ts/.test(
        command,
      ) ||
      !cwd ||
      (await realpath(cwd)) !== (await realpath(entry.path))
    )
      throw new Error(
        "Runtime ownership could not be proven; stop it manually",
      );
    verified.push(pid);
  }
  for (const pid of verified) process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 30000;
  while (
    verified.some((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    })
  ) {
    if (Date.now() > deadline)
      throw new Error("Runtime is still shutting down; worktree retained");
    await new Promise((done) => setTimeout(done, 100));
  }
  await stopWorktreePostgres(entry.path);
  return { path: entry.path, stopped: verified };
}
