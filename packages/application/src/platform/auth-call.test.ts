import { APIError } from "better-auth/api";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { callAuth } from "./auth-call";

const failedWith = (error: Error) =>
  Effect.runPromise(Effect.flip(callAuth(() => Promise.reject(error))));

it("passes on what the caller did wrong", async () => {
  expect(await failedWith(new APIError("CONFLICT", { message: "This slug is taken." }))).toMatchObject({
    code: "conflict",
    message: "This slug is taken.",
  });
});

it.each([
  new Error("connect ECONNREFUSED"),
  new APIError("INTERNAL_SERVER_ERROR", { message: "Email delivery is not configured" }),
])("counts everything else as our failure, and keeps it: %s", async (error) => {
  const failed = await failedWith(error);
  expect(failed.code).toBe("unavailable");
  expect(failed.cause).toBe(error);
});
