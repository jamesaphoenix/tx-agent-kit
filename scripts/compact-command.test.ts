import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { runCompact } from "./compact-command";
it("retains full diagnostics and exact failure status without noisy success output", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-"));
  try {
    const ok = await runCompact(
      process.execPath,
      ["-e", "console.log('verbose-success')"],
      { cwd: root, label: "unit" },
    );
    expect(ok.code).toBe(0);
    expect(await readFile(ok.log, "utf8")).toContain("verbose-success");
    const fail = await runCompact(
      process.execPath,
      ["-e", "console.error('failure-evidence');process.exit(7)"],
      { cwd: root, label: "types" },
    );
    expect(fail.code).toBe(7);
    expect(await readFile(fail.log, "utf8")).toContain("failure-evidence");
    const missing = await runCompact(join(root, "missing"), [], {
      cwd: root,
      label: "missing",
    });
    expect(missing.code).toBe(127);
    const timeout = await runCompact(
      process.execPath,
      ["-e", "setInterval(()=>{},1000)"],
      { cwd: root, label: "timeout", timeoutMs: 50 },
    );
    expect(timeout.code).toBe(124);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("keeps stdout to one JSON result and forwards interruption to its child group", async () => {
  const root = await mkdtemp(join(tmpdir(), "command-signal-")),
    ready = join(root, "ready");
  const script = `require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000);`;
  const runner = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href,
      resolve("scripts/check.ts"),
      "--json",
      "--label",
      "interrupted",
      "--",
      process.execPath,
      "-e",
      script,
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "",
    stderr = "";
  runner.stdout.on("data", (chunk) => (stdout += chunk));
  runner.stderr.on("data", (chunk) => (stderr += chunk));
  const exit = new Promise<number | null>((done) => runner.once("exit", done));
  try {
    await vi.waitFor(
      async () =>
        expect(existsSync(ready) ? await readFile(ready, "utf8") : stderr).toBe("ready"),
      { timeout: 20_000, interval: 20 },
    );
    runner.kill("SIGTERM");
    expect(await exit).toBe(143);
    expect(JSON.parse(stdout)).toMatchObject({
      ok: false,
      code: 143,
      label: "interrupted",
    });
    expect(stdout.trim().split("\n")).toHaveLength(1);
  } finally {
    runner.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
