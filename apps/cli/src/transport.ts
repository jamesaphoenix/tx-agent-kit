import {
  exposed,
  operationsById,
  refuseUnknownFields,
  requestTarget,
  type Capability,
  type Exposure,
  type RequestFields,
} from "@tx-agent-kit/application";
import { errorText, failure, type DomainError, type JsonValue } from "@tx-agent-kit/runtime";
import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { RemoteTransportError } from "./errors";
import type { CliProfile } from "./profiles";

/** The parts of an operation needed to call it over HTTP. */
interface RemoteOperation extends Exposure {
  readonly id: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly input: Schema.Top & { readonly DecodingServices: never };
}

/** Operation inputs are plain JSON structs: a validated input re-read as a JSON record. */
export const JsonInputRecordSchema = Schema.Record(
  Schema.String,
  Schema.UndefinedOr(Schema.Json),
);

/** Turn the API's JSON back into the operation's result type. */
export const decodeResult = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  output: S,
  result: JsonValue,
): Effect.Effect<S["Type"], DomainError> =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(output))(result).pipe(
    Effect.mapError((error) => failure("unavailable", "Invalid API result", error)),
  );

/**
 * What a refusal says: in our words, or in those of OAuth. Empty for the answer of something else,
 * such as a proxy in front of the API.
 */
const decodeRefusal = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
      error_description: Schema.optional(Schema.String),
    }),
  ),
);

/** Sends a request and reads the JSON it gets. `name` says in an error what was asked for. */
export const requestJson = (
  name: string,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<JsonValue, RemoteTransportError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(request).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "TRANSPORT_FAILED",
            message: `Request failed for ${name}: ${errorText(error)}`,
          }),
      ),
    );
    const { status } = response;
    const text = yield* response.text.pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "RESPONSE_READ_FAILED",
            status,
            message: `Failed reading response for ${name}: ${errorText(error)}`,
          }),
      ),
    );
    if (status < 200 || status >= 300) {
      const refusal = Option.getOrUndefined(decodeRefusal(text));
      return yield* new RemoteTransportError({
        code: refusal?.code ?? refusal?.error ?? "HTTP_ERROR",
        status,
        message:
          refusal?.message ?? refusal?.error_description ?? `Request failed (${status})`,
      });
    }
    if (text.trim().length === 0) return null;
    return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "INVALID_RESPONSE",
            status,
            message: `Response was not valid JSON: ${error.message}`,
          }),
      ),
    );
  });

/** Checks the input of an operation, and says where to send it. */
export const remoteTarget = (
  baseUrl: string,
  operation: RemoteOperation,
  rawInput: RequestFields,
) =>
  Effect.gen(function* () {
    const validatedRecord = yield* Schema.decodeUnknownEffect(
      operation.input,
      refuseUnknownFields,
    )(rawInput).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(JsonInputRecordSchema)),
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "invalid",
            status: 400,
            message: `Invalid input for ${operation.id}: ${error.message}`,
          }),
      ),
    );
    return yield* Effect.fromResult(
      requestTarget(baseUrl, operation, validatedRecord),
    ).pipe(
      Effect.mapError(
        ({ message }) =>
          new RemoteTransportError({ code: "invalid", status: 400, message }),
      ),
    );
  });

export const executeInternalRemoteOperation = (
  baseUrl: string,
  token: string,
  operation: RemoteOperation,
  rawInput: RequestFields,
): Effect.Effect<JsonValue, RemoteTransportError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const target = yield* remoteTarget(baseUrl, operation, rawInput);
    let request = HttpClientRequest.make(operation.method)(target.url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("accept", "application/json"),
    );

    if (operation.method !== "GET" && operation.method !== "DELETE") {
      request = HttpClientRequest.bodyJsonUnsafe(request, target.rest);
    }
    return yield* requestJson(operation.id, request);
  });

export const executeRemoteOperation = (
  baseUrl: string,
  token: string,
  operation: RemoteOperation,
  rawInput: RequestFields,
): Effect.Effect<JsonValue, RemoteTransportError, HttpClient.HttpClient> =>
  !exposed(operation, "cli")
    ? Effect.fail(
        new RemoteTransportError({
          code: "CLI_EXCLUDED",
          status: 403,
          message: "Operation is excluded from the CLI.",
        }),
      )
    : executeInternalRemoteOperation(baseUrl, token, operation, rawInput);

/** What a remote login may do with the CLI. */
export const fetchRemoteCapabilities = (
  { url, token }: CliProfile,
  selection: {
    readonly tenantId: string | undefined;
    readonly workspaceId: string | undefined;
  },
): Effect.Effect<
  readonly Capability[],
  RemoteTransportError | DomainError,
  HttpClient.HttpClient
> => {
  const operation = operationsById.getCapabilities;
  return executeInternalRemoteOperation(url, token, operation, selection).pipe(
    Effect.flatMap((result) => decodeResult(operation.output, result)),
    Effect.map((items) => items.filter(({ surfaces }) => surfaces.includes("cli"))),
  );
};
