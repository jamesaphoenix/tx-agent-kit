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

const Rows = Schema.fromJsonString(Schema.Array(Schema.JsonObject));

function passes(value: Schema.Json, op: string, wanted: readonly string[]): boolean {
  const [first = ""] = wanted;
  switch (op) {
    case "eq":
    case "in":
      return wanted.includes(String(value));
    case "contains":
      return String(value).toLowerCase().includes(first.toLowerCase());
    case "isNull":
      return (value === null) === (first === "true");
    default:
      throw new Error(`The fake API has no filter "${op}".`);
  }
}

/** One page of a list, filtered, sorted and cut like the API's. Its cursor is the position of the first row. */
export function pageResponse(rows: ReadonlyArray<object>, params: URLSearchParams): Response {
  let found = [...Schema.decodeSync(Rows)(JSON.stringify(rows))];
  for (const name of new Set(params.keys())) {
    const [kind, field, op] = name.split(".");
    if (kind === "filter") {
      found = found.filter((row) => passes(row[field], op, params.getAll(name)));
    }
  }
  const sortBy = params.get("sortBy");
  if (sortBy !== null) {
    const direction = params.get("sortOrder") === "asc" ? 1 : -1;
    found.sort(
      (a, b) =>
        direction * String(a[sortBy]).localeCompare(String(b[sortBy]), "en", { numeric: true }),
    );
  }
  const limit = Number(params.get("limit") ?? 25);
  const start = Number(params.get("cursor") ?? 0);
  const end = start + limit;
  return jsonResponse({
    items: found.slice(start, end),
    nextCursor: end < found.length ? String(end) : null,
    prevCursor: start > 0 ? String(Math.max(0, start - limit)) : null,
    hasMore: end < found.length,
    limit,
    ...(params.get("includeTotal") === "true" ? { total: found.length } : {}),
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
