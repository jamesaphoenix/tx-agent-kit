import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import type { ApplicationContext } from "./context";
import type { OperationContract } from "./platform/contract";

export interface DecodedScope {
  readonly tenantId?: string;
  readonly workspaceId?: string;
}

const extractScope = (value: object): DecodedScope => {
  const tenantId =
    "tenantId" in value && typeof value.tenantId === "string" ? value.tenantId : undefined;
  const workspaceId =
    "workspaceId" in value && typeof value.workspaceId === "string" ? value.workspaceId : undefined;
  return {
    ...(tenantId !== undefined ? { tenantId } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  };
};

/**
 * Attach the server code to an operation declared in a feature's contract. The handler's input and
 * result are typed by the contract; input from outside and every result are also checked at runtime.
 */
export const implement = <const Id extends string, Fields extends Schema.Struct.Fields, O, OE>(
  contract: OperationContract & {
    readonly id: Id;
    readonly input: Schema.Struct<Fields>;
    readonly output: Schema.Codec<O, OE>;
  },
  handler: (
    context: ApplicationContext,
    input: Schema.Struct<Fields>["Type"],
  ) => Effect.Effect<NoInfer<O>, DomainError>,
) => {
  const { input, output } = contract;

  const runDecoded = (
    context: ApplicationContext,
    value: Schema.Struct<Fields>["Type"],
  ): Effect.Effect<O, DomainError> =>
    Effect.gen(function* () {
      if (contract.access !== "public" && !context.actor)
        return yield* failure("unauthorized", "Please sign in.");
      const result = yield* handler(context, value);
      return yield* Schema.decodeUnknownEffect(Schema.toType(output))(result).pipe(
        Effect.mapError(() => failure("unavailable", "Operation returned an invalid result")),
      );
    });

  const isInput = Schema.is(Schema.toType(input));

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
    runDecoded,
    /**
     * Run with input an outer typed boundary already decoded. Callers holding the operation union
     * cannot name its input type, so the value is narrowed with the schema's guard, not cast.
     */
    runChecked: (context: ApplicationContext, value: object): Effect.Effect<O, DomainError> =>
      isInput(value)
        ? runDecoded(context, value)
        : Effect.fail(failure("invalid", "Operation input does not match its schema")),
    // unknown-input: raw user/API input is decoded once before invoking the typed handler.
    execute: (context: ApplicationContext, raw: unknown) =>
      Effect.gen(function* () {
        if (contract.access !== "public" && !context.actor)
          return yield* failure("unauthorized", "Please sign in.");
        const value = yield* Schema.decodeUnknownEffect(input)(raw).pipe(
          Effect.mapError((error) => failure("invalid", error.message)),
        );
        return yield* runDecoded(context, value);
      }),
    // unknown-input: raw transport input is decoded once before authorization and execution.
    executeWith: (
      raw: unknown,
      run: (
        scope: DecodedScope,
        exec: (context: ApplicationContext) => Effect.Effect<O, DomainError>,
      ) => Effect.Effect<O, DomainError>,
    ) =>
      Effect.gen(function* () {
        const value = yield* Schema.decodeUnknownEffect(input)(raw).pipe(
          Effect.mapError((error) => failure("invalid", error.message)),
        );
        return yield* run(extractScope(value), (context) => runDecoded(context, value));
      }),
  };
};
