import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import type { ApplicationContext } from "./context";
import type { Access, Effects, Exposure } from "./policy";

export interface OperationMetadata extends Exposure {
  readonly access: Access;
  readonly effects: Effects;
  readonly id: string;
  readonly group: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly public?: boolean;
  readonly admin?: boolean;
  readonly module?: string;
  readonly kind: "crud" | "custom";
  readonly resource?: string;
  readonly action?: "list" | "get" | "create" | "update" | "remove";
}

export interface DecodedScope {
  readonly tenantId?: string;
  readonly workspaceId?: string;
}

const extractScope = (value: object): DecodedScope => {
  const tenantId =
    "tenantId" in value && typeof value.tenantId === "string"
      ? value.tenantId
      : undefined;
  const workspaceId =
    "workspaceId" in value && typeof value.workspaceId === "string"
      ? value.workspaceId
      : undefined;
  return {
    ...(tenantId !== undefined ? { tenantId } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  };
};

/** Validate dynamic transport input once, while checking handler input and output types at definition time. */
export const op = <
  const Id extends string,
  Fields extends Schema.Struct.Fields,
  O,
  OE,
>(
  id: Id,
  command: string,
  method: OperationMetadata["method"],
  path: string,
  input: Schema.Struct<Fields>,
  output: Schema.Codec<O, OE>,
  execute: (
    context: ApplicationContext,
    input: Schema.Struct<Fields>["Type"],
  ) => Effect.Effect<NoInfer<O>, DomainError>,
  options: Partial<
    Pick<
      OperationMetadata,
      | "public"
      | "admin"
      | "module"
      | "group"
      | "kind"
      | "resource"
      | "action"
      | "access"
      | "effects"
      | "surfaces"
      | "protocol"
    >
  > = {},
) => {
  const isPublic = options.access ? options.access === "public" : options.public;

  const runDecoded = (
    context: ApplicationContext,
    value: Schema.Struct<Fields>["Type"],
  ): Effect.Effect<O, DomainError> =>
    Effect.gen(function* () {
      if (!isPublic && !context.actor)
        return yield* failure("unauthorized", "Please sign in.");
      const result = yield* execute(context, value);
      return yield* Schema.decodeUnknownEffect(Schema.toType(output))(
        result,
      ).pipe(
        Effect.mapError(() =>
          failure("unavailable", "Operation returned an invalid result"),
        ),
      );
    });

  const isInput = Schema.is(Schema.toType(input));

  return {
    id,
    command,
    method,
    path,
    input,
    output,
    group: command.split(" ")[0],
    kind: options.kind ?? ("custom" as const),
    ...options,
    ...(isPublic !== undefined ? { public: isPublic } : {}),
    access:
      options.access ??
      (options.public
        ? "public"
        : options.admin
          ? "admin"
          : path.includes(":tenantId")
            ? "member"
            : "user"),
    effects: options.effects ?? {
      readOnly: method === "GET",
      billable: false,
      destructive: method === "DELETE",
      idempotent: method === "GET" || method === "DELETE",
    },
    runDecoded,
    /**
     * Run with input an outer typed boundary already decoded. Callers holding the operation union
     * cannot name its input type, so the value is narrowed with the schema's guard, not cast.
     */
    runChecked: (
      context: ApplicationContext,
      value: object,
    ): Effect.Effect<O, DomainError> =>
      isInput(value)
        ? runDecoded(context, value)
        : Effect.fail(failure("invalid", "Operation input does not match its schema")),
    // unknown-input: raw user/API input is decoded once before invoking the typed handler.
    execute: (context: ApplicationContext, raw: unknown) =>
      Effect.gen(function* () {
        if (!isPublic && !context.actor)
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
        return yield* run(extractScope(value), (context) =>
          runDecoded(context, value),
        );
      }),
  };
};
