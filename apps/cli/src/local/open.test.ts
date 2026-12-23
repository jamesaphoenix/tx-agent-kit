import { inspect } from "node:util";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { closeWithin } from "./open";

it("stops waiting for a database that does not close", async () => {
  let closing = false;
  const opened = {
    dispose: () => {
      closing = true;
      return new Promise<void>(() => {});
    },
  };
  const answer = Effect.acquireRelease(
    Effect.succeed(opened),
    closeWithin("40 millis"),
  ).pipe(Effect.as("answer"), Effect.scoped);
  expect(await Effect.runPromise(answer)).toBe("answer");
  expect(closing).toBe(true);
}, 2_000);

it("says why something did not close", async () => {
  const print = vi.spyOn(console, "log").mockReturnValue(undefined);
  await Effect.runPromise(
    closeWithin("1 second")({ dispose: () => Promise.reject(new Error("A query still runs")) }),
  );
  expect(inspect(print.mock.calls)).toContain("A query still runs");
});
