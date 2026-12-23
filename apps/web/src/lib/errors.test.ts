import { failure, toHttpError } from "@tx-agent-kit/runtime/errors";
import { Cause } from "effect";
import { HttpApiClientError } from "effect/http-api";
import { expect, it } from "vitest";
import { formatErrorMessage, formatFailure } from "./errors";

const { HttpApiClientError: Unreadable } = HttpApiClientError;

it("shows the sentence that the API sent", () => {
  const error = toHttpError(failure("conflict", "This name is taken."));
  expect(formatErrorMessage(error)).toBe("This name is taken.");
});

it.each([
  ["an outage", { kind: "StatusCodeError", status: 502 }, "temporarily unavailable"],
  ["an answer that is not the API's", { kind: "StatusCodeError", status: 413 }, "refused (HTTP 413)"],
  ["no connection", { kind: "TransportError" }, "Check your connection"],
  ["an answer in another shape", { kind: "SchemaError" }, "Reload the page"],
] as const)("explains %s", (_, failed, sentence) => {
  expect(formatErrorMessage(new Unreadable(failed))).toContain(sentence);
});

it("shows no stack trace for a bug in a query", () => {
  const taken = toHttpError(failure("conflict", "This name is taken."));
  expect(formatFailure(Cause.fail(taken))).toBe("This name is taken.");
  expect(formatFailure(Cause.die(new TypeError("x is undefined")))).toBe(
    "Something went wrong. Please try again.",
  );
});
