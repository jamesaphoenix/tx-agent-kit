import type { McpToolDefinition, RequestFields } from "@tx-agent-kit/application/api";
import { Schema } from "effect";

/** Path and query fields by name, and the request body under `body`. */
export const ToolArguments = Schema.StructWithRest(
  Schema.Struct({ body: Schema.optionalKey(Schema.JsonObject) }),
  [Schema.Record(Schema.String, Schema.Json)],
);

/** The organization and workspace this MCP connection is held to. */
export interface PinnedContext {
  readonly tenantId: string | undefined;
  readonly workspaceId: string | undefined;
  /** Leaves out the tools that work outside an organization, such as creating another one. */
  readonly onlyThisTenant?: boolean;
}

interface ToolInput {
  readonly args: RequestFields;
  readonly body: RequestFields;
}

const accepts = (tool: McpToolDefinition, field: string): boolean =>
  tool.path.includes(`{${field}}`) || Object.hasOwn(tool.inputSchema.properties, field);

const bodyAccepts = (tool: McpToolDefinition, field: string): boolean => {
  const properties = tool.inputSchema.properties.body?.properties;
  return typeof properties === "object" && properties !== null && Object.hasOwn(properties, field);
};

export const isToolAllowed = (tool: McpToolDefinition, pinned: PinnedContext): boolean => {
  if (pinned.onlyThisTenant && !accepts(tool, "tenantId")) return false;
  return !(pinned.workspaceId && tool.name === "workspace_createWorkspace");
};

const pinField = (
  fields: Readonly<Record<string, Schema.Json | undefined>>,
  field: string,
  selected: string,
  accepted: boolean,
): Record<string, Schema.Json | undefined> | undefined => {
  const current = fields[field];
  if (current === undefined) {
    return accepted ? { ...fields, [field]: selected } : { ...fields };
  }
  return current === selected ? { ...fields } : undefined;
};

/**
 * Hold a tool call to the pinned organization and workspace: fill them in where the tool takes
 * them, and return undefined when the call names a different one.
 */
export const applySelection = (
  tool: McpToolDefinition,
  { body: rawBody, ...rawArgs }: typeof ToolArguments.Type,
  pinned: PinnedContext,
): ToolInput | undefined => {
  let args: Record<string, Schema.Json | undefined> = rawArgs;
  let body: Record<string, Schema.Json | undefined> = { ...rawBody };

  for (const field of ["tenantId", "workspaceId"] as const) {
    const selected = pinned[field];
    if (!selected) continue;
    const nextArgs = pinField(args, field, selected, accepts(tool, field));
    if (!nextArgs) return undefined;
    const nextBody = pinField(body, field, selected, bodyAccepts(tool, field));
    if (!nextBody) return undefined;
    args = nextArgs;
    body = nextBody;
  }
  const namesWorkspace = /\/workspaces\/\{id\}(?:\/|$)/.test(tool.path);
  if (pinned.workspaceId && namesWorkspace) {
    const nextArgs = pinField(args, "id", pinned.workspaceId, true);
    if (!nextArgs) return undefined;
    args = nextArgs;
  }
  return { args, body };
};
