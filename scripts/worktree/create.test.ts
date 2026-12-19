import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { git } from "./lifecycle";
const exec = promisify(execFile);
it("creates from the caller's exact HEAD when invoked inside another feature worktree", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-create-base-"));
  try {
    await git(root, ["init", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.test"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
    await git(root, ["add", "."]);
    await git(root, ["commit", "-m", "main"]);
    const caller = join(root, ".worktrees/caller");
    await git(root, ["worktree", "add", "-b", "caller", caller]);
    await writeFile(join(caller, "feature.txt"), "feature-only");
    await git(caller, ["add", "."]);
    await git(caller, ["commit", "-m", "feature"]);
    await exec(
      process.execPath,
      [
        "--import",
        fileURLToPath(import.meta.resolve("tsx")),
        fileURLToPath(new URL("./create.ts", import.meta.url)),
        "child",
        "--no-setup",
      ],
      { cwd: caller },
    );
    expect(
      await git(join(root, ".worktrees/child"), ["rev-parse", "HEAD"]),
    ).toBe(await git(caller, ["rev-parse", "HEAD"]));
    expect(
      await readFile(join(root, ".worktrees/child/feature.txt"), "utf8"),
    ).toBe("feature-only");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
