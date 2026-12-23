import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  AppHttpErrors,
  DomainErrorCode,
  failure,
  failureResponse,
  fromCause,
  toHttpError,
  unavailableResponse,
} from "./errors";

describe("the errors of the API", () => {
  it.each([
    ["invalid", "ValidationError", 400],
    ["unauthorized", "AuthenticationError", 401],
    ["forbidden", "AuthorizationError", 403],
    ["not_found", "NotFoundError", 404],
    ["module_disabled", "ModuleDisabledError", 404],
    ["conflict", "ConflictError", 409],
    ["rate_limited", "RateLimitError", 429],
  ] as const)("answers %s with %s and status %i", async (code, tag, status) => {
    const response = failureResponse(code, "What went wrong.");
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      _tag: tag,
      code,
      message: "What went wrong.",
    });
    expect(failure(code, "").httpApiStatus).toBe(status);
    // The status that the typed API and its clients use comes from the class.
    const HttpError = AppHttpErrors.find((error) =>
      Schema.is(error)(toHttpError(failure(code, ""))),
    );
    expect(HttpError?.ast.annotations?.httpApiStatus).toBe(status);
  });

  it("tell a caller only that something of ours failed, and never what", async () => {
    const response = unavailableResponse();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      _tag: "UnavailableError",
      code: "unavailable",
      message: "The service is temporarily unavailable. Please try again.",
    });
  });

  it("has one error for each code", () => {
    expect(AppHttpErrors).toHaveLength(DomainErrorCode.literals.length);
  });
});

describe("an error that something else threw", () => {
  it("is a failure of ours and stays its cause, whatever status it has", () => {
    const thrown = Object.assign(new Error("No such price: 'price_1'"), { statusCode: 400 });
    const error = fromCause(thrown);
    expect(error).toMatchObject({
      code: "unavailable",
      message: "Unable to complete the operation",
    });
    expect(error.cause).toBe(thrown);
  });

  it("is left alone when an operation failed with it", () => {
    const error = failure("conflict", "This name is taken.");
    expect(fromCause(error)).toBe(error);
  });
});
