import { expect, it } from "vitest";
import { nativeLogRecord } from "./logger";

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
