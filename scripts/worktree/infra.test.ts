import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, it } from "vitest";
import { ensureWorktreeContext } from "@tx-agent-kit/local-runtime";
import { stopSharedInfrastructure } from "./infra";
import { git } from "./lifecycle";

let root = "";

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("stops shared infrastructure only when no worktree uses it", async () => {
  root = await mkdtemp(join(tmpdir(), "node-shared-stop-"));
  await git(root, ["init", "-b", "main"]);
  await git(root, ["config", "user.email", "test@example.test"]);
  await git(root, ["config", "user.name", "Test"]);
  await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "init"]);
  const other = join(root, ".worktrees/other");
  await git(root, ["worktree", "add", "-b", "other", other]);
  const context = await ensureWorktreeContext(other);

  const runtime = join(other, "state/runtime.json");
  await writeFile(
    runtime,
    JSON.stringify({
      root: context.root,
      pid: process.pid,
      api: `http://127.0.0.1:${context.ports.api}`,
      web: `http://localhost:${context.ports.web}`,
    }),
  );
  await expect(stopSharedInfrastructure(root)).rejects.toThrow(
    "active worktree",
  );
  await rm(runtime);

  const release = await lock(join(other, "state"), { realpath: false });
  await expect(stopSharedInfrastructure(root)).rejects.toThrow("CLI/setup");
  await release();

  expect(await stopSharedInfrastructure(root)).toEqual({
    stopped: true,
    dataRetained: true,
  });
});
