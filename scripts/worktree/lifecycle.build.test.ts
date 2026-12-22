import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access } from "node:fs/promises";
import { Schema } from "effect";
import { readWorktreeDatabase } from "@tx-agent-kit/local-runtime";
import { git, managedWorktree, removeWorktree } from "./lifecycle";
const exec = promisify(execFile);
const decodeBalance = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Struct({ balance: Schema.Number }) }),
  ),
);
const decodeOperations = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
);
const decodeVerify = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ runtime: Schema.NullOr(Schema.Json) })),
);
test(
  "creates, resumes, uses and removes a real isolated template worktree",
  { timeout: 180000 },
  async () => {
    const root = process.cwd(),
      sha = await git(root, ["rev-parse", "HEAD"]),
      branch = `validation/lifecycle-${crypto.randomUUID()}`;
    await exec(
      "pnpm",
      ["exec", "tsx", "scripts/worktree/create.ts", branch, sha, "--no-setup"],
      { cwd: root },
    );
    const entry = await managedWorktree(root, branch);
    const command = (args: string[], cwd = root) =>
      exec("pnpm", args, { cwd, maxBuffer: 8 * 1024 * 1024, timeout: 120000 });
    try {
      await command(["worktree", "setup", branch]);
      // A second setup must preserve the same database and seeded credit balance.
      const before = await readWorktreeDatabase(entry.path);
      await command(["worktree", "setup", branch]);
      assert.deepEqual(await readWorktreeDatabase(entry.path), before);
      const output = await command(
        ["--silent", "cli", "credits", "balance"],
        entry.path,
      );
      assert.equal(decodeBalance(output.stdout).data.balance, 1000);
      const capabilities = await command(
        ["--silent", "cli", "api", "list"],
        entry.path,
      );
      assert.ok(
        decodeOperations(capabilities.stdout).data.some(
          (op) => op.id === "getCreditAccount",
        ),
      );
      const verify = await command(["--silent", "worktree", "verify", branch]);
      assert.equal(decodeVerify(verify.stdout).runtime, null);
    } finally {
      await removeWorktree(root, branch, { yes: true, mergedInto: sha });
    }
    await assert.rejects(access(entry.path));
    assert.ok(
      !(await git(root, ["worktree", "list", "--porcelain"])).includes(branch),
    );
  },
);
