import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
it("loads capability contracts directly without a catalogue initialisation cycle", async () => {
  const result = await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(new URL("./capabilities.ts", import.meta.url).href)});console.log("loaded")`,
    ],
    { cwd: process.cwd() },
  );
  expect(result.stdout.trim()).toBe("loaded");
}, 60_000);
