import { Schema } from "effect";

export function jsonResponse(
  body: object | ReadonlyArray<object | string | number | boolean | null>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function errorResponse(
  tag:
    | "ValidationError"
    | "AuthenticationError"
    | "AuthorizationError"
    | "NotFoundError"
    | "ConflictError"
    | "UnavailableError",
  message: string,
  status = 400,
): Response {
  return jsonResponse({ _tag: tag, message }, status);
}

/** Decode a request body the way the server would, so a test fails on a malformed request. */
export function parseBody<S extends Schema.Codec<object>>(
  schema: S,
  raw: string | null,
): S["Type"] {
  return Schema.decodeSync(Schema.fromJsonString(schema))(raw ?? "{}");
}
