import { Cause, Effect, Exit } from "effect";
import { assert, expect, it } from "vitest";
import { attempt } from "./attempt";

it("tells which line made the call that failed", async () => {
  const offline = Object.assign(new Error("Offline"), { stack: "Error: Offline" });
  const exit = await Effect.runPromiseExit(attempt(() => Promise.reject(offline)));
  assert(Exit.isFailure(exit));
  expect(Cause.pretty(exit.cause)).toMatch(/infrastructure\.call \(.*attempt\.test\.ts/);
});
