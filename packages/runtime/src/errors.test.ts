import { describe, expect, it } from "vitest";
import { SchemaAST } from "effect";
import {
  AppHttpErrors,
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  DatabaseError,
  ExternalServiceError,
  InsufficientCreditsError,
  NotFoundError,
  RateLimitError,
  UnavailableError,
  ValidationError,
  failure,
  toHttpError,
} from "./errors";

describe("typed HTTP domain errors", () => {
  it("annotates every AppHttpError schema and class with its exact HTTP status", () => {
    const expected = [
      [ValidationError, 400],
      [AuthenticationError, 401],
      [InsufficientCreditsError, 402],
      [AuthorizationError, 403],
      [NotFoundError, 404],
      [ConflictError, 409],
      [RateLimitError, 429],
      [ExternalServiceError, 502],
      [DatabaseError, 503],
      [UnavailableError, 503],
    ] as const;

    expect(AppHttpErrors).toHaveLength(expected.length);
    for (const [ErrorClass, status] of expected) {
      expect(ErrorClass.httpApiStatus).toBe(status);
      const instance = new ErrorClass({ message: "test" });
      expect(instance.httpApiStatus).toBe(status);
      const annotations = SchemaAST.resolve(ErrorClass.ast);
      expect(annotations?.httpApiStatus).toBe(status);
    }
  });

  it("maps legacy DomainError codes cleanly to HTTP-annotated errors", () => {
    expect(toHttpError(failure("invalid", "bad"))).toBeInstanceOf(
      ValidationError,
    );
    expect(toHttpError(failure("unauthorized", "no auth"))).toBeInstanceOf(
      AuthenticationError,
    );
    expect(toHttpError(failure("forbidden", "no role"))).toBeInstanceOf(
      AuthorizationError,
    );
    expect(toHttpError(failure("not_found", "missing"))).toBeInstanceOf(
      NotFoundError,
    );
    expect(toHttpError(failure("conflict", "dup"))).toBeInstanceOf(
      ConflictError,
    );
    expect(toHttpError(failure("unavailable", "down"))).toBeInstanceOf(
      UnavailableError,
    );
    expect(failure("not_found", "missing").httpApiStatus).toBe(404);
  });
});
