import { Effect } from "effect";
import { expect, it } from "vitest";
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
