import { Option, Schema } from "effect";
import {
  exposed,
  operations,
  type Operation,
} from "@tx-agent-kit/application";
import type { JsonValue } from "@tx-agent-kit/runtime";

/** Static interface only. The executing runtime owns module availability and current authorisation. */
export const cliCatalog = (
  definitions: readonly Operation[] = operations,
): Operation[] =>
  definitions.filter((operation) => exposed(operation, "cli"));

export const findCliOperationById = (
  id: string,
  definitions: readonly Operation[] = operations,
): Operation | undefined =>
  cliCatalog(definitions).find((operation) => operation.id === id);

export const groupCliOperations = (
  definitions: readonly Operation[] = operations,
): ReadonlyMap<string, readonly Operation[]> => {
  const groups = new Map<string, Operation[]>();
  for (const operation of cliCatalog(definitions)) {
    const [group] = operation.command.split(" ");
    if (!group) continue;
    const list = groups.get(group);
    if (list) {
      list.push(operation);
    } else {
      groups.set(group, [operation]);
    }
  }
  return groups;
};

interface CliOperationSummary {
  readonly command: string;
  readonly id: string;
  readonly method: Operation["method"];
  readonly path: string;
  readonly group: string;
  readonly access: Operation["access"];
  readonly effects: Operation["effects"];
  readonly module?: string | undefined;
}

export const operationSummary = (
  operation: Operation,
): CliOperationSummary => ({
  command: operation.command,
  id: operation.id,
  method: operation.method,
  path: operation.path,
  group: operation.group,
  access: operation.access,
  effects: operation.effects,
  ...(operation.module !== undefined ? { module: operation.module } : {}),
});

export const operationJsonSchemas = (operation: Operation) => ({
  input: Schema.toJsonSchemaDocument(operation.input).schema,
  output: Schema.toJsonSchemaDocument(operation.output).schema,
});

export const camelToKebab = (value: string): string =>
  value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

export const kebabToCamel = (value: string): string =>
  value.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());

const STRING_ONLY_FIELDS = new Set([
  "id",
  "tenantId",
  "workspaceId",
  "userId",
  "requestId",
  "actionId",
  "email",
  "name",
  "slug",
  "title",
  "description",
  "body",
  "evidence",
  "operation",
  "target",
  "kind",
  "status",
  "role",
  "trigger",
]);

// Every identifier is a string, whatever it looks like: `--run-id 123` must not become 123.
const isStringOnlyField = (field: string): boolean =>
  STRING_ONLY_FIELDS.has(field) || /Ids?$/.test(field);

const decodeJsonValueOption = Schema.decodeOption(
  Schema.fromJsonString(Schema.Json),
);

const decodeObjectSchema = Schema.decodeUnknownSync(
  Schema.Struct({
    properties: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Struct({ type: Schema.optionalKey(Schema.Json) }),
      ),
    ),
  }),
);

/** Input fields the operation declares as strings: their flag values are sent as typed text. */
export const stringFieldNames = (operation: Operation): ReadonlySet<string> => {
  const { properties = {} } = decodeObjectSchema(operationJsonSchemas(operation).input);
  return new Set(
    Object.entries(properties)
      .filter(([, property]) => property.type === "string")
      .map(([name]) => name),
  );
};

export const coerceCliFieldValue = (
  field: string,
  raw: string,
  stringFields?: ReadonlySet<string>,
): JsonValue => {
  if (stringFields?.has(field)) return raw;
  if (raw === "null") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (
    (raw.startsWith("{") && raw.endsWith("}")) ||
    (raw.startsWith("[") && raw.endsWith("]"))
  ) {
    const parsed = decodeJsonValueOption(raw);
    if (Option.isSome(parsed)) return parsed.value;
  }
  if (/^-?\d+$/.test(raw) && !isStringOnlyField(field)) {
    return Number(raw);
  }
  return raw;
};
