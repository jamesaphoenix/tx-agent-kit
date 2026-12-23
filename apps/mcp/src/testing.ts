// Test-only: an API that allows some operations and remembers what it is asked to do.
import type { CapabilityRecord } from "@tx-agent-kit/application/api";
import { Schema } from "effect";

const capability = (id: string): CapabilityRecord => ({
  id,
  command: "test",
  method: "GET",
  path: "/",
  access: "member",
  status: "allowed",
  effects: {
    readOnly: true,
    billable: false,
    destructive: false,
    idempotent: true,
  },
  surfaces: ["api", "sdk", "cli", "mcp"],
});

export const fakeApi = (...allowed: string[]) => {
  const discoveries: Request[] = [];
  const calls: Request[] = [];
  return {
    /** The questions which operations the caller may use. */
    discoveries,
    calls,
    fetch: async (request: Request) => {
      if (new URL(request.url).pathname === "/api/capabilities") {
        discoveries.push(request);
        return Response.json(allowed.map(capability));
      }
      calls.push(request);
      return Response.json({ done: true });
    },
  };
};

const decodeReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.optional(
        Schema.Struct({
          tools: Schema.optional(
            Schema.Array(Schema.Struct({ name: Schema.String })),
          ),
          isError: Schema.optional(Schema.Boolean),
          content: Schema.optional(
            Schema.Array(Schema.Struct({ text: Schema.String })),
          ),
        }),
      ),
      error: Schema.optional(Schema.Struct({ message: Schema.String })),
    }),
  ),
);

/** The parts of a JSON-RPC reply that tests look at. */
export const readReply = (json: string) => {
  const { result, error } = decodeReply(json);
  return {
    tools: result?.tools?.map(({ name }) => name),
    failed: error !== undefined || result?.isError === true,
    text: result?.content?.[0]?.text ?? error?.message,
  };
};
