import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runCompact } from "./compact-command";
it("retains full diagnostics and exact failure status without noisy success output", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-command-"));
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
  const { spawn } = await import("node:child_process"),
    { pathToFileURL } = await import("node:url"),
    { resolve } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "edge-command-signal-")),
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
    const deadline = Date.now() + 3000;
    while ((await readFile(ready, "utf8").catch(() => "")) !== "ready") {
      if (Date.now() > deadline)
        throw new Error("Child was not ready: " + stderr);
      await new Promise((done) => setTimeout(done, 20));
    }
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
});
