import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import type { Selection } from "./authorization";
import type { ApplicationContext } from "./context";
import { refuseUnknownFields, type OperationContract } from "./contract";
import type { RequestFields } from "./request";

/** An operation with its input: which organization and workspace it is about, and how to run it. */
export interface Call<Output> {
  readonly selection: Selection;
  readonly run: (context: ApplicationContext) => Effect.Effect<Output, DomainError>;
}

/** An operation with its server code. */
export interface Implementation<Input, Output> extends OperationContract {
  /** Takes input that the HTTP API has already decoded. */
  readonly prepare: (input: Input) => Call<Output>;
  /** Takes input as it was sent, and checks it. */
  readonly decode: (fields: RequestFields) => Effect.Effect<Call<Output>, DomainError>;
}

const selectionOf = (input: object): Selection => ({
  ...("tenantId" in input && typeof input.tenantId === "string"
    ? { tenantId: input.tenantId }
    : {}),
  ...("workspaceId" in input && typeof input.workspaceId === "string"
    ? { workspaceId: input.workspaceId }
    : {}),
});

/**
 * Attach the server code to an operation declared in a feature's contract. The contract types the
 * handler's input and result, and every result is also checked at runtime.
 */
export const implement = <const Id extends string, Fields extends Schema.Struct.Fields, O, OE>(
  contract: OperationContract & {
    readonly id: Id;
    readonly input: Schema.Struct<Fields> & { readonly DecodingServices: never };
    readonly output: Schema.Codec<O, OE>;
  },
  handler: (
    context: ApplicationContext,
    input: Schema.Struct<Fields>["Type"],
  ) => Effect.Effect<NoInfer<O>, DomainError>,
) => {
  const { input, output } = contract;
  const checkResult = Schema.decodeUnknownEffect(Schema.toType(output));

  const prepare = (value: Schema.Struct<Fields>["Type"]): Call<O> => ({
    selection: selectionOf(value),
    run: (context) =>
      handler(context, value).pipe(
        Effect.flatMap((result) =>
          checkResult(result).pipe(
            Effect.mapError((error) =>
              failure("unavailable", "Operation returned an invalid result", error),
            ),
          ),
        ),
      ),
  });

  return {
    id: contract.id,
    group: contract.group,
    command: contract.command,
    method: contract.method,
    path: contract.path,
    access: contract.access,
    effects: contract.effects,
    ...(contract.module !== undefined ? { module: contract.module } : {}),
    ...(contract.protocol !== undefined ? { protocol: contract.protocol } : {}),
    ...(contract.surfaces !== undefined ? { surfaces: contract.surfaces } : {}),
    input,
    output,
    prepare,
    decode: (fields: RequestFields): Effect.Effect<Call<O>, DomainError> =>
      Schema.decodeUnknownEffect(input, refuseUnknownFields)(fields).pipe(
        Effect.mapBoth({
          onFailure: ({ message }) => failure("invalid", message),
          onSuccess: prepare,
        }),
      ),
  };
};
