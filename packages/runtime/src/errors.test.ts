import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  AppHttpErrors,
  DomainErrorCode,
  failure,
  failureResponse,
  toHttpError,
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
    ["unavailable", "UnavailableError", 503],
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

  it("has one error for each code", () => {
    expect(AppHttpErrors).toHaveLength(DomainErrorCode.literals.length);
  });
});
