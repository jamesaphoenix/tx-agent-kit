import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  access,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  git,
  listWorktrees,
  managedWorktree,
  removeWorktree,
  verifyWorktree,
} from "./lifecycle";
const exec = promisify(execFile);
it("protects dirty/unmerged/live worktrees, archives evidence and removes only the merged checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-worktree-")),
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
    await git(root, ["merge", "--ff-only", "feature"]);
    await mkdir(join(path, "state/commands"), { recursive: true });
    await writeFile(
      join(path, "state/commands/check.log"),
      "retained-evidence",
    );
    await writeFile(
      join(path, `state/native-${process.pid}.json`),
      JSON.stringify({ pid: process.pid }),
    );
    await expect(
      removeWorktree(root, "feature", { yes: true }),
    ).rejects.toThrow("native");
    await rm(join(path, `state/native-${process.pid}.json`));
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

it("releases the runtime heartbeat before slow Git deletion and blocks startup while removing", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-slow-removal-")),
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
    const { ensureWorktreeContext, assertWorktreeAvailable } =
      await import("./context");
    await ensureWorktreeContext(path);
    await writeFile(join(path, "state/removing.json"), "{}");
    await expect(assertWorktreeAvailable(path)).rejects.toThrow(
      "being removed",
    );
    await expect(ensureWorktreeContext(path)).rejects.toThrow("being removed");
    await rm(join(path, "state/removing.json"));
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
  const root = await mkdtemp(join(tmpdir(), "edge-t3-repo-")),
    t3Home = await mkdtemp(join(tmpdir(), "edge-t3-home-")),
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
