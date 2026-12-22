import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { afterEach, expect, it, vi } from "vitest";
import { exitAfterCleanup } from "./resilience";
import { reportFailedExit } from "./sentry";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  {
    exitCode: 1,
    reports: [
      {
        type: "NativeProcessFailed",
        value: "A native process stopped with an error",
        environment: "staging",
        tags: { process: "dispatcher" },
      },
    ],
  },
  { exitCode: 0, reports: [] },
] as const)(
  "sends $reports.length report(s) for a process that exits with $exitCode",
  async ({ exitCode, reports }) => {
    vi.stubEnv("SENTRY_DSN", TEST_SENTRY_DSN);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response());
    const exit = vi.fn();
    await exitAfterCleanup({
      exitCode,
      steps: [
        reportFailedExit({ environment: "staging" }, exitCode, "dispatcher"),
      ],
      armBackstop: () => {},
      exit,
      log: () => {},
    });
    expect(exit).toHaveBeenCalledWith(exitCode);
    expect(sentryReports(fetch.mock.calls)).toEqual(reports);
  },
);
