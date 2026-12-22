import type { DoctorReport } from "@tx-agent-kit/local-runtime";
import { Effect } from "effect";
import { CliCommandError } from "../errors";
import { emitCommandOutput, type SharedCliOptions } from "../output";

const formatDoctorHuman = (report: DoctorReport): string => {
  const header = `Doctor (${report.ok ? "OK" : "FAIL"}): ${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail`;
  const lines = report.checks.map((check) => {
    const tag = check.status.toUpperCase().padEnd(4);
    const detail = check.detail ? `\n         -> ${check.detail}` : "";
    return `[${tag}] ${check.id}: ${check.message}${detail}`;
  });
  return [header, ...lines].join("\n");
};

/** Print a doctor report, then fail the command if any check failed. */
export const reportDoctor = (label: string, report: DoctorReport, shared: SharedCliOptions) =>
  Effect.gen(function* () {
    yield* emitCommandOutput(label, report, shared, formatDoctorHuman, report.ok);
    if (!report.ok) {
      return yield* new CliCommandError({
        code: "DOCTOR_FAILED",
        message: `Doctor reported ${report.summary.fail} failing check(s).`,
        silent: true,
      });
    }
  });
