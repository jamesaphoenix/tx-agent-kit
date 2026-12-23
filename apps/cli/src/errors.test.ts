import { failure, fromCause } from "@tx-agent-kit/runtime";
import { expect, it } from "vitest";
import { formatErrorDetails } from "./errors";

it("says why an operation could not be completed", () => {
  const refused = fromCause(new Error("connect ECONNREFUSED 127.0.0.1:5432"));
  expect(formatErrorDetails(refused)).toEqual({
    code: "unavailable",
    message: "Unable to complete the operation: connect ECONNREFUSED 127.0.0.1:5432",
    silent: false,
  });
});

it("shows a mistake of the caller as it is", () => {
  const { message } = formatErrorDetails(failure("not_found", "Nobody is called ada@example.test"));
  expect(message).toBe("Nobody is called ada@example.test");
});
