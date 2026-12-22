import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertWorktreeAvailable,
  ensureWorktreeContext,
  readWorktreeContext,
  registeredContexts,
  withSharedLock,
} from "./index";

const exec = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const repository = async () => {
  const root = await mkdtemp(join(tmpdir(), "local-runtime-infra-"));
  roots.push(root);
  await exec("git", ["init", "-b", "main", root]);
  return root;
};

/** Another checkout of the same repository. */
const addWorktree = async (root: string) => {
  const path = join(root, ".worktrees/other");
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
  await exec("git", ["-C", root, ...identity, "commit", "--allow-empty", "-m", "init"]);
  await exec("git", ["-C", root, "worktree", "add", "-b", "other", path]);
  return path;
};

describe("worktree registry", () => {
  it("gives concurrent setups one identity per checkout and ports of their own, and rejects a copied identity", async () => {
    const root = await repository();
    const other = await addWorktree(root);
    const [a, b, again] = await Promise.all([
      ensureWorktreeContext(root),
      ensureWorktreeContext(other),
      ensureWorktreeContext(root),
    ]);
    expect(a.id).toBe(again.id);
    expect(a.id).not.toBe(b.id);
    expect(a.project).toBe(b.project);
    expect(
      new Set([...Object.values(a.ports), ...Object.values(b.ports)]).size,
    ).toBe(8);
    expect(await registeredContexts(root)).toHaveLength(2);

    await copyFile(
      join(root, "state/worktree.json"),
      join(other, "state/worktree.json"),
    );
    await expect(readWorktreeContext(other)).rejects.toThrow("ownership");
    expect(await registeredContexts(root)).toEqual([a]);
  });

  it("gives an older worktree a DevTools port and keeps the rest of its identity", async () => {
    const root = await repository();
    const { ports, ...identity } = await ensureWorktreeContext(root);
    const { devtoolsMcp: _removed, ...olderPorts } = ports;
    await writeFile(
      join(root, "state/worktree.json"),
      JSON.stringify({ ...identity, ports: olderPorts }),
    );
    const upgraded = await ensureWorktreeContext(root);
    expect(upgraded).toMatchObject({ ...identity, ports: olderPorts });
    expect(upgraded.ports.devtoolsMcp).toBeGreaterThanOrEqual(1024);
    expect(await readWorktreeContext(root)).toEqual(upgraded);
    expect(await registeredContexts(root)).toEqual([upgraded]);
  });

  it("fails on an entry it cannot read, because it may hide a worktree in use", async () => {
    const root = await repository();
    const registry = join(root, "state/shared/worktrees");
    await mkdir(registry, { recursive: true });
    await writeFile(join(registry, `${"a".repeat(24)}.json`), "{");
    await expect(registeredContexts(root)).rejects.toThrow("Invalid");
  });

  it("does not set up a worktree that is being removed", async () => {
    const root = await repository();
    await mkdir(join(root, "state"));
    await writeFile(join(root, "state/removing.json"), "{}");
    await expect(assertWorktreeAvailable(root)).rejects.toThrow("being removed");
    await expect(ensureWorktreeContext(root)).rejects.toThrow("being removed");
  });

  it("runs actions under one lock in turn, and passes on what they throw", async () => {
    const root = await repository();
    const events: string[] = [];
    const action = (name: string) =>
      withSharedLock(root, "example", async () => {
        events.push(`${name} starts`);
        await new Promise((done) => setTimeout(done, 50));
        events.push(`${name} ends`);
      });
    await Promise.all([action("a"), action("b")]);
    expect(events).toHaveLength(4);
    expect(events[1]).toBe(events[0].replace("starts", "ends"));

    const error = new Error("the action failed");
    await expect(
      withSharedLock(root, "example", () => Promise.reject(error)),
    ).rejects.toBe(error);
  });
});
