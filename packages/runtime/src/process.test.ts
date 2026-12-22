import { Cause, Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { processLogger } from "./process";

afterEach(() => {
  vi.restoreAllMocks();
});

it("prints one line of JSON for a log of a deployed process, and never the error", async () => {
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
