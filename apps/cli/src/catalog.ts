import { Array as Arr, Option, Schema } from "effect";
import {
  exposed,
  operations,
  refuseUnknownFields,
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

/** The operations by the first word of their command, such as `credits` in `credits balance`. */
export const groupCliOperations = () =>
  Arr.groupBy(cliCatalog(), ({ command }) => command.split(" ")[0] ?? command);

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
  input: Schema.toJsonSchemaDocument(operation.input, refuseUnknownFields).schema,
  output: Schema.toJsonSchemaDocument(operation.output).schema,
});

export const camelToKebab = (value: string): string =>
  value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

export const kebabToCamel = (value: string): string =>
  value.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

/** What a flag means: the text itself where the field takes text, otherwise the JSON it spells. */
export const flagValue = (operation: Operation, name: string, text: string): JsonValue => {
  const fields: Readonly<Record<string, Schema.Top>> = operation.input.fields;
  const field = fields[name];
  return field && Schema.is(Schema.toEncoded(field))(text)
    ? text
    : Option.getOrElse(decodeJson(text), () => text);
};
