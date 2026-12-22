import { Cause, Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { nativeLogRecord, processLogger } from "./logger";

afterEach(() => {
  vi.restoreAllMocks();
});

it("prints one line of JSON for a log of a deployed worker, and never the error", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = new Error("Could not mail person@example.test");
  for (const reason of [error, Cause.fail(error)])
    await Effect.runPromise(
      Effect.logWarning("A background step failed", reason).pipe(
        Effect.annotateLogs({ step: "sendPendingEmails", failures: 2 }),
        Effect.provide(processLogger("prod")),
      ),
    );
  const line = JSON.stringify({
    severity: "WARN",
    message: "A background step failed",
    attributes: { step: "sendPendingEmails", failures: 2 },
  });
  expect(warn.mock.calls).toEqual([[line], [line]]);
});

it("retains bounded SDK identity and severity while removing arbitrary host-log messages, causes and inputs", () => {
  const secret = "private-sdk-log-sentinel";
  const record = nativeLogRecord({
    level: "WARN",
    message: "Activity failed",
    timestampNanos: 1n,
    meta: {
      workflowId: "workflow-1",
      attempt: 2,
      error: new Error(secret),
      input: { password: secret },
      durationMs: 12,
    },
  });
  expect(record).toEqual({
    severity: "WARN",
    message: "Activity failed",
    attributes: { workflowId: "workflow-1", attempt: 2, durationMs: 12 },
  });
  expect(JSON.stringify(record)).not.toContain(secret);
  expect(
    nativeLogRecord({ level: "ERROR", message: secret, timestampNanos: 1n })
      .message,
  ).toBe("Temporal SDK event");
});
