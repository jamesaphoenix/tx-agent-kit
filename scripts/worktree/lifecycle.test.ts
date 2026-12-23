import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  rm,
  access,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { lock } from "proper-lockfile";
import { expect, it } from "vitest";
import { ensureWorktreeContext } from "@tx-agent-kit/local-runtime";
import {
  git,
  listWorktrees,
  managedWorktree,
  removeWorktree,
  stopWorktree,
  verifyWorktree,
} from "./lifecycle";
const exec = promisify(execFile);
it("protects dirty/unmerged/live worktrees, archives evidence and removes only the merged checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "worktree-")),
    path = join(root, ".worktrees/feature");
  try {
    await exec("git", ["init", "-b", "main", root]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);
    await git(root, ["worktree", "add", "-b", "feature", path]);
    expect(
      (await listWorktrees(root)).find((entry) => entry.branch === "feature")
        ?.managed,
    ).toBe(true);
    await writeFile(join(path, "change.txt"), "work");
    await expect(
      removeWorktree(root, "feature", { yes: true }),
    ).rejects.toThrow("dirty");
    await git(path, ["add", "."]);
    await git(path, ["commit", "-m", "feature"]);
    await expect(
      removeWorktree(root, "feature", { yes: true }),
    ).rejects.toThrow("not merged");
    await expect(
      removeWorktree(root, "feature", { yes: true, mergedInto: "mian" }),
    ).rejects.toThrow("Not a valid object name mian");
    await git(root, ["merge", "--ff-only", "feature"]);
    await mkdir(join(path, "state/commands"), { recursive: true });
    await writeFile(
      join(path, "state/commands/check.log"),
      "retained-evidence",
    );
    for (const locked of ["state", "state/dev"]) {
      const release = await lock(join(path, locked), { realpath: false, update: 1_000 });
      await expect(
        removeWorktree(root, "feature", { yes: true }),
      ).rejects.toThrow("Stop pnpm dev");
      await release();
    }
    expect((await verifyWorktree(root, "feature")).dirty).toBe(false);
    const preview = await removeWorktree(root, "feature", { yes: false });
    expect(preview.removed).toBe(false);
    await access(path);
    const result = await removeWorktree(root, "feature", { yes: true });
    expect(result.removed).toBe(true);
    expect(
      await readFile(join(result.archive, "commands/check.log"), "utf8"),
    ).toBe("retained-evidence");
    await expect(access(path)).rejects.toThrow();
    await expect(removeWorktree(root, "main", { yes: true })).rejects.toThrow(
      "Only registered",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reports a worktree as stopped only when nothing uses it any more", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kit-stop-"))),
    path = join(root, ".worktrees/feature");
  try {
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\nscripts/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);
    await git(root, ["worktree", "add", "-b", "feature", path]);
    await mkdir(join(path, "scripts"));
    await writeFile(join(path, "scripts/dev.ts"), "setInterval(() => {}, 1000);");
    await mkdir(join(path, "state"));
    const record = (pid?: number) =>
      writeFile(
        join(path, "state/runtime.json"),
        JSON.stringify({
          root: path,
          pid,
          startedAt: "2026-12-23T09:00:00.000Z",
          services: ["api"],
        }),
      );
    // After a restart of the computer, another program can have the process id that was saved.
    await record(process.pid);
    expect(await stopWorktree(root, "feature")).toEqual({ path, stopped: [] });

    const dev = spawn(process.execPath, ["scripts/dev.ts"], { cwd: path });
    await record(dev.pid);
    // The servers of `pnpm dev` need a moment to close, and it keeps the lock until then.
    const release = await lock(join(path, "state/dev"), { realpath: false, update: 1_000 });
    const stopping = stopWorktree(root, "feature");
    await once(dev, "exit");
    expect(await Promise.race([stopping, sleep(500, "still stopping")])).toBe(
      "still stopping",
    );
    await release();
    expect(await stopping).toEqual({ path, stopped: [dev.pid] });
    expect(await removeWorktree(root, "feature", { yes: true })).toMatchObject({
      removed: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("releases the runtime heartbeat before slow Git deletion", async () => {
  const root = await mkdtemp(join(tmpdir(), "slow-removal-")),
    path = join(root, ".worktrees/feature"),
    originalPath = process.env.PATH;
  try {
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);
    await git(root, ["worktree", "add", "-b", "feature", path]);
    await ensureWorktreeContext(path);
    const realGit = (await exec("sh", ["-c", "command -v git"])).stdout.trim(),
      bin = join(root, "state/bin");
    await mkdir(bin, { recursive: true });
    const quoted = "'" + realGit.replaceAll("'", "'\\''") + "'";
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\n${quoted} "$@"\nresult=$?\nif [ "$3" = "worktree" ] && [ "$4" = "remove" ]; then sleep 6; fi\nexit "$result"\n`,
      { mode: 0o700 },
    );
    process.env.PATH = `${bin}:${originalPath}`;
    const result = await removeWorktree(root, "feature", { yes: true });
    expect(result.removed).toBe(true);
    await expect(access(path)).rejects.toThrow();
  } finally {
    process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

it("manages T3 Code worktrees under T3CODE_HOME and resolves the current worktree when branch is omitted", async () => {
  const root = await mkdtemp(join(tmpdir(), "t3-repo-")),
    t3Home = await mkdtemp(join(tmpdir(), "t3-home-")),
    t3Path = join(t3Home, "worktrees", basename(root), "feat-t3-abcdef1234567890"),
    originalT3Home = process.env.T3CODE_HOME;
  try {
    process.env.T3CODE_HOME = t3Home;
    await exec("git", ["init", "-b", "main", root]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);
    await mkdir(join(t3Home, "worktrees", basename(root)), { recursive: true });
    await git(root, ["worktree", "add", "-b", "feat/t3", t3Path]);
    expect(
      (await listWorktrees(root)).find((entry) => entry.branch === "feat/t3")
        ?.managed,
    ).toBe(true);
    const resolved = await managedWorktree(t3Path);
    expect(resolved.branch).toBe("feat/t3");
    expect((await verifyWorktree(t3Path)).dirty).toBe(false);
    const removed = await removeWorktree(root, "feat/t3", { yes: true });
    expect(removed.removed).toBe(true);
    await expect(access(t3Path)).rejects.toThrow();
  } finally {
    if (originalT3Home === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = originalT3Home;
    await rm(root, { recursive: true, force: true });
    await rm(t3Home, { recursive: true, force: true });
  }
});
