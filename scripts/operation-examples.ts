import { Schema } from "effect";
import { isJsonObject, isReadonlyArray } from "@tx-agent-kit/runtime";
import type { Operation } from "@tx-agent-kit/application";
import type { JsonObject, JsonValue } from "@tx-agent-kit/runtime";
const jsonArray = (value: JsonValue | undefined): ReadonlyArray<JsonValue> =>
  isReadonlyArray(value) ? value : [];
const jsonObjects = (value: JsonValue | undefined): ReadonlyArray<JsonObject> =>
  jsonArray(value).filter(isJsonObject);
const jsonObject = (value: JsonValue | undefined): JsonObject =>
  isJsonObject(value) ? value : {};
/** Examples come from the input contract; validation rejects unsupported schema features. */
export function operationExample(operation: Operation): {
  inputSchema: JsonObject;
  example?: JsonObject;
} {
  const document = Schema.decodeUnknownSync(Schema.JsonObject)(
    Schema.toJsonSchemaDocument(operation.input).schema,
  );
  const example = (schema: JsonObject, key = "", depth = 0): JsonValue => {
    if (depth > 8) return null;
    if (typeof schema.$ref === "string") {
      const name = schema.$ref.slice(schema.$ref.lastIndexOf("/") + 1);
      const definition = jsonObject(document.$defs ?? document.definitions)[name];
      return isJsonObject(definition) ? example(definition, key, depth + 1) : null;
    }
    if (schema.const !== undefined) return schema.const;
    if (schema.enum !== undefined) return jsonArray(schema.enum)[0] ?? null;
    if (schema.default !== undefined) return schema.default;
    const [first, ...rest] = jsonObjects(schema.anyOf ?? schema.oneOf);
    if (first)
      return example(
        [first, ...rest].find((choice) => choice.type !== "null") ?? first,
        key,
        depth + 1,
      );
    const type = typeof schema.type === "string"
      ? schema.type
      : jsonArray(schema.type).find((type) => type !== "null");
    if (type === "object") {
      const fields = jsonObject(schema.properties),
        required = jsonArray(schema.required).filter(
          (key) => typeof key === "string",
        );
      return Object.fromEntries(
        required.map((key) => [
          key,
          example(jsonObject(fields[key]), key, depth + 1),
        ]),
      );
    }
    if (type === "array")
      return Array.from(
        { length: typeof schema.minItems === "number" ? schema.minItems : 0 },
        () => example(jsonObject(schema.items), key, depth + 1),
      );
    if (type === "boolean") return false;
    if (type === "integer" || type === "number")
      return Math.max(
        1,
        typeof schema.minimum === "number" ? schema.minimum : 1,
        typeof schema.exclusiveMinimum === "number"
          ? schema.exclusiveMinimum + 1
          : 1,
      );
    if (type === "null") return null;
    if (type === "string") {
      const value =
        key === "tenantId"
          ? "ORG_ID"
          : key === "workspaceId"
            ? "WORKSPACE_ID"
            : key === "id"
              ? "RESOURCE_ID"
              : schema.format === "email" || /email/i.test(key)
                ? "example@example.test"
                : schema.format === "date-time"
                  ? "2026-01-01T00:00:00.000Z"
                  : "example";
      return value.padEnd(
        typeof schema.minLength === "number"
          ? Math.min(schema.minLength, 1000)
          : 0,
        "x",
      );
    }
    return {};
  };
  const value = jsonObject(example(document));
  try {
    Schema.decodeUnknownSync(operation.input)(value);
    return { inputSchema: document, example: value };
  } catch {
    return { inputSchema: document };
  }
}
