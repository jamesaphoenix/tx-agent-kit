import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { open, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  git,
  managedWorktree,
  stopWorktree,
  removeWorktree,
} from "./lifecycle";
const exec = promisify(execFile);
async function stopOwnedChild(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  const deadline = Date.now() + 15000;
  while (child.exitCode === null && child.signalCode === null) {
    if (Date.now() > deadline)
      throw new Error(
        "Owned dev process is still shutting down; checkout retained",
      );
    await new Promise((done) => setTimeout(done, 100));
  }
}
test(
  "isolates two live API/web/CLI runtimes, cookies and teardown on shared infrastructure",
  { timeout: 420000 },
  async () => {
    const root = process.cwd(),
      sha = await git(root, ["rev-parse", "HEAD"]);
    const fixtures: {
      branch: string;
      path: string;
      child?: ChildProcess;
      runtime?: { root: string; pid: number; api: string; web: string };
    }[] = [];
    const request = (url: string, init: RequestInit = {}) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
    const command = (args: string[], cwd = root) =>
      exec("pnpm", args, { cwd, timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    try {
      for (const name of ["alpha", "bravo"]) {
        const branch = `validation/runtime-${name}-${crypto.randomUUID()}`;
        await command([
          "exec",
          "tsx",
          "scripts/worktree/create.ts",
          branch,
          sha,
          "--no-setup",
        ]);
        const entry = await managedWorktree(root, branch),
          fixture = { branch, path: entry.path } as (typeof fixtures)[number];
        fixtures.push(fixture);
        await command(["worktree", "setup", branch]);
        await mkdir(join(root, "state/evidence"), { recursive: true });
        const log = await open(
          join(root, `state/evidence/runtime-${name}.log`),
          "a",
          0o600,
        );
        const child = spawn("pnpm", ["dev"], {
          cwd: entry.path,
          detached: true,
          stdio: ["ignore", log.fd, log.fd],
          env: process.env,
        });
        fixture.child = child;
        child.on("error", () => {});
        await log.close();
        const deadline = Date.now() + 90000;
        while (Date.now() < deadline) {
          const runtime = JSON.parse(
            await readFile(
              join(entry.path, "state/runtime.json"),
              "utf8",
            ).catch(() => "null"),
          ) as typeof fixture.runtime;
          if (runtime) {
            const response = await request(runtime.api + "/api/health").catch(
              () => undefined,
            );
            if (response?.ok) {
              fixture.runtime = runtime;
              break;
            }
          }
          if (child.exitCode !== null)
            throw new Error(
              `Runtime ${name} exited; inspect state/evidence/runtime-${name}.log`,
            );
          await new Promise((done) => setTimeout(done, 200));
        }
        assert.ok(
          fixture.runtime,
          `Runtime ${name} readiness; inspect state/evidence/runtime-${name}.log`,
        );
      }
      for (const [index, fixture] of fixtures.entries()) {
        const context = JSON.parse(
          await readFile(join(fixture.path, "state/worktree.json"), "utf8"),
        ) as { token: string };
        const log = await readFile(
          join(
            root,
            `state/evidence/runtime-${index === 0 ? "alpha" : "bravo"}.log`,
          ),
          "utf8",
        );
        assert.ok(
          !log.includes(context.token),
          "Development output must not print storage credentials",
        );
      }
      const [a, b] = fixtures;
      assert.notEqual(a.runtime!.api, b.runtime!.api);
      assert.notEqual(a.runtime!.web, b.runtime!.web);
      const accounts = await Promise.all(
        fixtures.map(async (fixture) => {
          const response = await request(
            fixture.runtime!.api + "/api/auth/sign-up/email",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: fixture.runtime!.web,
              },
              body: JSON.stringify({
                name: "Isolation check",
                email: "same@isolation.example.test",
                password: "isolated-password-123",
              }),
            },
          );
          assert.equal(response.status, 200);
          const cookies = response.headers
            .getSetCookie()
            .map((cookie) => cookie.split(";")[0]);
          const body = (await response.json()) as {
            user: { id: string };
            token: string;
          };
          return {
            id: body.user.id,
            cookie: cookies.join("; "),
            names: cookies.map((cookie) => cookie.split("=")[0]),
          };
        }),
      );
      assert.notEqual(accounts[0].id, accounts[1].id);
      assert.ok(
        accounts[0].names.every((name) => !accounts[1].names.includes(name)),
        "Cookies must be worktree-specific across localhost ports",
      );
      for (let index = 0; index < fixtures.length; index++) {
        const response = await request(
          fixtures[index].runtime!.api + "/api/auth/get-session",
          { headers: { cookie: accounts[index].cookie } },
        );
        const session = (await response.json()) as { user: { id: string } };
        assert.equal(session.user.id, accounts[index].id);
        const foreign = await request(
          fixtures[index].runtime!.api + "/api/auth/get-session",
          { headers: { cookie: accounts[1 - index].cookie } },
        );
        assert.equal(await foreign.json(), null);
        const result = await command(
          ["--silent", "cli", "credits", "balance"],
          fixtures[index].path,
        );
        assert.equal(
          (JSON.parse(result.stdout) as { data: { balance: number } }).data
            .balance,
          1000,
        );
      }
      await stopWorktree(root, a.branch);
      await git(a.path, ["restore", "--staged", "--worktree", "."]);
      await removeWorktree(root, a.branch, { yes: true, mergedInto: sha });
      a.path = "";
      assert.equal((await request(b.runtime!.api + "/api/health")).status, 200);
      const surviving = await command(
        ["--silent", "cli", "credits", "balance"],
        b.path,
      );
      assert.equal(
        (JSON.parse(surviving.stdout) as { data: { balance: number } }).data
          .balance,
        1000,
      );
    } finally {
      for (const fixture of fixtures)
        if (fixture.path) {
          await stopWorktree(root, fixture.branch);
          await stopOwnedChild(fixture.child);
          await git(fixture.path, ["restore", "--staged", "--worktree", "."]);
          await removeWorktree(root, fixture.branch, {
            yes: true,
            mergedInto: sha,
          });
        }
    }
  },
);
