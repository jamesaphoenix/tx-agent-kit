import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { afterEach, expect, it, vi } from "vitest";
import { ensureWorktreeContext, repositoryIdentity } from "@tx-agent-kit/local-runtime";
import { stopSharedInfrastructure } from "./infra";
import { git } from "./lifecycle";

let root = "";
const stopped = { stopped: true, dataRetained: true };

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
      startedAt: "2026-12-22T09:00:00.000Z",
      services: ["api"],
    }),
  );
  const inUse = `in use by ${context.root}`;
  for (const target of ["state/dev", "state"]) {
    const release = await lock(join(other, target), { realpath: false, update: 1_000 });
    await expect(stopSharedInfrastructure(root)).rejects.toThrow(inUse);
    await release();
  }

  // After a restart of the computer, another program can have the process id that was saved.
  expect(await stopSharedInfrastructure(root)).toEqual(stopped);

  // Right after a kill the lock still counts, but nobody renews it any more.
  await rm(runtime);
  const left = join(other, "state/dev.lock");
  const nineSecondsAgo = Date.now() / 1_000 - 9;
  await mkdir(left);
  await utimes(left, nineSecondsAgo, nineSecondsAgo);
  expect(await stopSharedInfrastructure(root)).toEqual(stopped);
});

it("stops every container with this repository's label, and none when Docker is off", async () => {
  root = await mkdtemp(join(tmpdir(), "node-shared-stop-"));
  await git(root, ["init", "-b", "main"]);
  const { project, primary } = await repositoryIdentity(root);
  const docker = join(root, "docker");
  const calls = join(root, "calls");
  await writeFile(
    docker,
    `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$1" = stop ] || printf 'one\\ntwo\\n'\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
  // No file under state/ names them, as after somebody deleted it.
  expect(await stopSharedInfrastructure(root)).toEqual(stopped);
  expect(await readFile(calls, "utf8")).toBe(
    `ps --quiet --filter label=tx-agent-kit.shared=${project}:${primary}\nstop one two\n`,
  );

  await writeFile(docker, "#!/bin/sh\nexit 1\n");
  expect(await stopSharedInfrastructure(root)).toEqual(stopped);
});
