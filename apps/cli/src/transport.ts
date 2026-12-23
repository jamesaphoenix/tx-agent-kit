import {
  Capability,
  exposed,
  refuseUnknownFields,
  requestTarget,
  type Exposure,
  type RequestFields,
} from "@tx-agent-kit/application";
import { failure, type DomainError, type JsonValue } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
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
    Effect.mapError(() => failure("unavailable", "Invalid API result")),
  );

const RemoteErrorBodySchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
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

    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "TRANSPORT_FAILED",
            message: `Request failed for ${operation.id}: ${error.message}`,
          }),
      ),
    );

    const text = yield* response.text.pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "RESPONSE_READ_FAILED",
            status: response.status,
            message: `Failed reading response for ${operation.id}: ${error.message}`,
          }),
      ),
    );

    if (response.status < 200 || response.status >= 300) {
      const parsedError = yield* Schema.decodeEffect(
        Schema.fromJsonString(RemoteErrorBodySchema),
      )(text).pipe(
        Effect.catch(() =>
          Effect.succeed<{
            readonly code?: string | undefined;
            readonly message?: string | undefined;
          }>({}),
        ),
      );
      return yield* new RemoteTransportError({
          code: parsedError.code ?? "HTTP_ERROR",
          status: response.status,
          message:
            parsedError.message ?? `Request failed (${response.status})`,
        });
    }

    if (text.trim().length === 0) {
      return null;
    }

    return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(
      text,
    ).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "INVALID_RESPONSE",
            status: response.status,
            message: `Response was not valid JSON: ${error.message}`,
          }),
      ),
    );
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

export const fetchRemoteCapabilities = (
  profile: CliProfile,
  selection: {
    readonly tenantId?: string | undefined;
    readonly workspaceId?: string | undefined;
  },
): Effect.Effect<
  readonly Capability[],
  RemoteTransportError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const target = yield* Effect.try({
      try: () => new URL("/api/capabilities", profile.url),
      catch: () =>
        new RemoteTransportError({
          code: "INVALID_URL",
          message: `Invalid profile URL: ${profile.url}`,
        }),
    });
    if (selection.tenantId) {
      target.searchParams.set("tenantId", selection.tenantId);
    }
    if (selection.workspaceId) {
      target.searchParams.set("workspaceId", selection.workspaceId);
    }
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.get(target.toString()).pipe(
          HttpClientRequest.bearerToken(profile.token),
          HttpClientRequest.setHeader("accept", "application/json"),
        ),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new RemoteTransportError({
              code: "TRANSPORT_FAILED",
              message: `Capability discovery failed: ${error.message}`,
            }),
        ),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* new RemoteTransportError({
          code: "DISCOVERY_FAILED",
          status: response.status,
          message: `Capability discovery failed (${response.status})`,
        });
    }
    const text = yield* response.text.pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "RESPONSE_READ_FAILED",
            message: `Capability response unreadable: ${error.message}`,
          }),
      ),
    );
    const items = yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.Array(Capability)),
    )(text).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "INVALID_RESPONSE",
            message: `Invalid capability payload: ${error.message}`,
          }),
      ),
    );
    return items.filter((item) => item.surfaces.includes("cli"));
  });
