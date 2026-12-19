import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { runCompact } from "./compact-command";

const args = process.argv.slice(2);
const separator = args.indexOf("--");
if (separator < 0 || !args[separator + 1]) {
  throw new Error(
    "Usage: pnpm check [--json] [--label NAME] [--timeout-ms N] -- <program> [arguments]",
  );
}

const flags = args.slice(0, separator);
const labelAt = flags.indexOf("--label");
const timeoutAt = flags.indexOf("--timeout-ms");
const timeoutMs = timeoutAt >= 0 ? Number(flags[timeoutAt + 1]) : undefined;
if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
  throw new Error("Invalid timeout");
}

const result = await runCompact(args[separator + 1], args.slice(separator + 2), {
  cwd: process.cwd(),
  label: labelAt >= 0 ? flags[labelAt + 1] : basename(args[separator + 1]),
  ...(timeoutMs !== undefined ? { timeoutMs } : {}),
});

process.stdout.write(
  flags.includes("--json")
    ? `${JSON.stringify(result)}\n`
    : `${result.ok ? "PASS" : "FAIL"} ${result.label} (${result.durationMs}ms). Diagnostics: ${result.log}\n`,
);
if (!result.ok) process.stderr.write(await readFile(result.log, "utf8"));
process.exitCode = result.code;
