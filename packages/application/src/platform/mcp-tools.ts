import { isJsonObject, isReadonlyArray } from "@tx-agent-kit/query";
import { Schema } from "effect";
import { OpenApi, type HttpApi, type HttpApiGroup } from "effect/http-api";
import { exposed, type Effects } from "./policy";
import type { OperationContract } from "./contract";

export interface McpToolDefinition {
  readonly operation: string;
  readonly module?: string;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
  readonly effects: Effects;
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly method: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, Schema.JsonObject>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

// Only the parts of the generated OpenAPI document that MCP tool derivation reads.
const OpenApiParameterSpec = Schema.Struct({
  in: Schema.String,
  name: Schema.String,
  required: Schema.optionalKey(Schema.Boolean),
  schema: Schema.optionalKey(Schema.JsonObject),
});

const OpenApiOperationSpec = Schema.Struct({
  operationId: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.optionalKey(Schema.Array(OpenApiParameterSpec)),
  requestBody: Schema.optionalKey(
    Schema.Struct({
      content: Schema.optionalKey(
        Schema.Struct({
          "application/json": Schema.optionalKey(
            Schema.Struct({ schema: Schema.optionalKey(Schema.JsonObject) }),
          ),
        }),
      ),
    }),
  ),
});

const OpenApiDocumentSpec = Schema.Struct({
  paths: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Record(Schema.String, OpenApiOperationSpec)),
  ),
  components: Schema.optionalKey(
    Schema.Struct({
      schemas: Schema.optionalKey(Schema.Record(Schema.String, Schema.JsonObject)),
    }),
  ),
});

const dereferenceSchema = (
  schema: Schema.JsonObject,
  components: Readonly<Record<string, Schema.JsonObject>>,
  seen: ReadonlySet<string> = new Set(),
): Schema.JsonObject => {
  const ref = schema.$ref;
  if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
    const key = ref.slice("#/components/schemas/".length);
    if (!seen.has(key)) {
      const target = components[key];
      if (target) {
        const nextSeen = new Set(seen);
        nextSeen.add(key);
        return dereferenceSchema(target, components, nextSeen);
      }
    }
  }
  const result: Record<string, Schema.Json> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (isJsonObject(value)) {
      result[key] = dereferenceSchema(value, components, seen);
    } else if (isReadonlyArray(value)) {
      result[key] = value.map((item) =>
        isJsonObject(item) ? dereferenceSchema(item, components, seen) : item,
      );
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

const buildToolInputSchema = (
  operation: typeof OpenApiOperationSpec.Type,
  components: Readonly<Record<string, Schema.JsonObject>>,
): McpToolDefinition["inputSchema"] => {
  const parameters = (operation.parameters ?? []).filter(
    (param) => param.in === "path" || param.in === "query",
  );
  const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
  const properties: Record<string, Schema.JsonObject> = {};
  for (const param of parameters) {
    properties[param.name] = param.schema
      ? dereferenceSchema(param.schema, components)
      : { type: "string" };
  }
  if (bodySchema) {
    properties.body = dereferenceSchema(bodySchema, components);
  }
  const required = [
    ...parameters.filter((param) => param.required).map((param) => param.name),
    ...(bodySchema ? ["body"] : []),
  ];
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
};

const toMcpTool = (
  route: { readonly path: string; readonly method: string },
  operation: typeof OpenApiOperationSpec.Type,
  context: {
    readonly byId: ReadonlyMap<string, OperationContract>;
    readonly components: Readonly<Record<string, Schema.JsonObject>>;
  },
): McpToolDefinition | undefined => {
  if (!operation.operationId || operation.operationId === "health.health") {
    return undefined;
  }
  const id = operation.operationId.split(".").at(-1);
  if (!id) return undefined;
  const meta = context.byId.get(id);
  if (!meta || !exposed(meta, "mcp")) return undefined;

  const upperMethod = route.method.toUpperCase();
  return {
    operation: id,
    ...(meta.module ? { module: meta.module } : {}),
    annotations: {
      readOnlyHint: meta.effects.readOnly,
      destructiveHint: meta.effects.destructive,
      idempotentHint: meta.effects.idempotent,
      openWorldHint: true,
    },
    effects: meta.effects,
    name: operation.operationId.replaceAll(".", "_"),
    description: operation.description ?? `${upperMethod} ${route.path}`,
    path: route.path,
    method: upperMethod,
    inputSchema: buildToolInputSchema(operation, context.components),
  };
};

/** Derive one MCP tool per exposed operation from the API's own OpenAPI document. */
export const mcpTools = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
  catalog: readonly OperationContract[],
): readonly McpToolDefinition[] => {
  const raw = OpenApi.fromApi(api);
  const spec = Schema.decodeUnknownSync(OpenApiDocumentSpec)(raw);
  const context = {
    components: spec.components?.schemas ?? {},
    byId: new Map(catalog.map((item) => [item.id, item])),
  };
  const tools: McpToolDefinition[] = [];

  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods)) {
      const tool = toMcpTool({ path, method }, operation, context);
      if (tool) tools.push(tool);
    }
  }

  return tools;
};
