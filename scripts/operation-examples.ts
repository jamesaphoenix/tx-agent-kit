import { Option, Schema } from "effect";
import { isJsonObject, isReadonlyArray } from "@tx-agent-kit/runtime";
import type { Operation } from "@tx-agent-kit/application";
import type { JsonObject, JsonValue } from "@tx-agent-kit/runtime";

const jsonArray = (value: JsonValue | undefined): ReadonlyArray<JsonValue> =>
  isReadonlyArray(value) ? value : [];
const jsonObjects = (value: JsonValue | undefined): ReadonlyArray<JsonObject> =>
  jsonArray(value).filter(isJsonObject);
const jsonObject = (value: JsonValue | undefined): JsonObject =>
  isJsonObject(value) ? value : {};

function resolveSchemaType(schema: JsonObject): JsonValue | undefined {
  if (typeof schema.type === "string") return schema.type;
  return jsonArray(schema.type).find((candidate) => candidate !== "null");
}

function baseStringExample(schema: JsonObject, key: string): string {
  if (key === "tenantId") return "ORG_ID";
  if (key === "workspaceId") return "WORKSPACE_ID";
  if (key === "id") return "RESOURCE_ID";
  if (schema.format === "email" || /email/i.test(key)) {
    return "example@example.test";
  }
  if (schema.format === "date-time") return "2026-01-01T00:00:00.000Z";
  return "example";
}

function stringExample(schema: JsonObject, key: string): string {
  const minLength =
    typeof schema.minLength === "number"
      ? Math.min(schema.minLength, 1000)
      : 0;
  return baseStringExample(schema, key).padEnd(minLength, "x");
}

function numberExample(schema: JsonObject): number {
  const min = typeof schema.minimum === "number" ? schema.minimum : 1;
  const exclusiveMin =
    typeof schema.exclusiveMinimum === "number"
      ? schema.exclusiveMinimum + 1
      : 1;
  return Math.max(1, min, exclusiveMin);
}

function resolveRefDefinition(
  document: JsonObject,
  ref: string,
): JsonObject | undefined {
  const name = ref.slice(ref.lastIndexOf("/") + 1);
  const definition = jsonObject(document.$defs ?? document.definitions)[name];
  return isJsonObject(definition) ? definition : undefined;
}

function buildExampleByType(
  document: JsonObject,
  schema: JsonObject,
  key: string,
  depth: number,
): JsonValue {
  switch (resolveSchemaType(schema)) {
    case "object": {
      const fields = jsonObject(schema.properties);
      const required = jsonArray(schema.required).filter(
        (field) => typeof field === "string",
      );
      return Object.fromEntries(
        required.map((field) => [
          field,
          buildExample(document, jsonObject(fields[field]), field, depth + 1),
        ]),
      );
    }
    case "array":
      return Array.from(
        { length: typeof schema.minItems === "number" ? schema.minItems : 0 },
        () => buildExample(document, jsonObject(schema.items), key, depth + 1),
      );
    case "boolean":
      return false;
    case "integer":
    case "number":
      return numberExample(schema);
    case "null":
      return null;
    case "string":
      return stringExample(schema, key);
    default:
      return {};
  }
}

function buildExample(
  document: JsonObject,
  schema: JsonObject,
  key = "",
  depth = 0,
): JsonValue {
  if (depth > 8) return null;
  if (typeof schema.$ref === "string") {
    const definition = resolveRefDefinition(document, schema.$ref);
    return definition ? buildExample(document, definition, key, depth + 1) : null;
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return jsonArray(schema.enum)[0] ?? null;
  if (schema.default !== undefined) return schema.default;

  const choices = jsonObjects(schema.anyOf ?? schema.oneOf);
  if (choices[0]) {
    const preferred =
      choices.find((choice) => choice.type !== "null") ?? choices[0];
    return buildExample(document, preferred, key, depth + 1);
  }

  return buildExampleByType(document, schema, key, depth);
}

/** Examples come from the input contract; validation rejects unsupported schema features. */
export function operationExample(operation: Operation): {
  inputSchema: JsonObject;
  example?: JsonObject;
} {
  const document = Schema.decodeUnknownSync(Schema.JsonObject)(
    Schema.toJsonSchemaDocument(operation.input).schema,
  );
  const value = jsonObject(buildExample(document, document));
  const isValid = Option.isSome(
    Schema.decodeUnknownOption(operation.input)(value),
  );
  return { inputSchema: document, ...(isValid ? { example: value } : {}) };
}
