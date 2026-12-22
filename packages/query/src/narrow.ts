import type { Schema } from "effect";

// The reviewed home for written type predicates, which the compiler does not check. It is the only
// file no-type-escapes lists for them: narrow with these instead of writing another.

/**
 * `Array.isArray` that keeps the element type of a readonly array. The built-in narrows one to
 * `any[]`, and does not rule it out when the check fails.
 */
export const isReadonlyArray = <Value>(
  value: Value,
): value is Extract<
  Value,
  ReadonlyArray<string | number | bigint | boolean | object | null | undefined>
> => Array.isArray(value);

/** Tells a JSON object from the other JSON values, without walking its contents. */
export const isJsonObject = (
  value: Schema.Json | undefined,
): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
