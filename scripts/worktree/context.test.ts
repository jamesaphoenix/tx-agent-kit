import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { git } from "./lifecycle";
import {
  ensureWorktreeContext,
  readWorktreeContext,
  registeredContexts,
} from "./context";
it("allocates stable identities and distinct ports under concurrent setup, rejecting copied ownership", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-identities-"));
  try {
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "init"]);
    const other = join(root, ".worktrees/other");
    await git(root, ["worktree", "add", "-b", "other", other]);
    const [a, b, again] = await Promise.all([
      ensureWorktreeContext(root),
      ensureWorktreeContext(other),
      ensureWorktreeContext(root),
    ]);
    expect(a.id).toBe(again.id);
    expect(a.id).not.toBe(b.id);
    expect(a.project).toBe(b.project);
    expect(a.ports.devtoolsMcp).toBeGreaterThanOrEqual(1024);
    expect(b.ports.devtoolsMcp).toBeGreaterThanOrEqual(1024);
    expect(a.ports.devtoolsMcp).not.toBe(b.ports.devtoolsMcp);
    expect(
      new Set([...Object.values(a.ports), ...Object.values(b.ports)]).size,
    ).toBe(8);
    expect(await registeredContexts(root)).toHaveLength(2);
    await writeFile(
      join(other, "state/worktree.json"),
      await readFile(join(root, "state/worktree.json")),
    );
    await expect(readWorktreeContext(other)).rejects.toThrow("ownership");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
