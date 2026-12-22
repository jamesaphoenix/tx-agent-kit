import { isLocalhostUrl } from "@tx-agent-kit/runtime";
import { Console, Duration, Effect, FileSystem, Path, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { RemoteTransportError } from "./errors";
import { validateProfileName, writeCliProfile } from "./profiles";

const DeviceCodeResponseSchema = Schema.Struct({
  error: Schema.optional(Schema.String),
  error_description: Schema.optional(Schema.String),
  verification_uri_complete: Schema.optional(Schema.String),
  verification_uri: Schema.optional(Schema.String),
  user_code: Schema.optional(Schema.String),
  interval: Schema.optional(Schema.Number),
  expires_in: Schema.optional(Schema.Number),
  device_code: Schema.optional(Schema.String),
  access_token: Schema.optional(Schema.String),
});

const validateProfileOrigin = (
  rawUrl: string,
): Effect.Effect<string, RemoteTransportError> =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => new URL(rawUrl),
      catch: () =>
        new RemoteTransportError({
          code: "INVALID_URL",
          message: `Invalid profile URL: ${rawUrl}`,
        }),
    });
    if (
      parsed.protocol !== "https:" &&
      !isLocalhostUrl(parsed, { requireHttp: true, allowCredentials: false })
    ) {
      return yield* new RemoteTransportError({
          code: "INSECURE_URL",
          message: "Remote credentials require HTTPS (loopback HTTP allowed locally).",
        });
    }
    return parsed.origin;
  });

export const loginProfileWithTokenEnv = (
  profileName: string,
  rawUrl: string,
  tokenEnvVar: string,
): Effect.Effect<
  { readonly profile: string; readonly authenticated: true },
  RemoteTransportError,
  HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const safeName = yield* validateProfileName(profileName);
    const origin = yield* validateProfileOrigin(rawUrl);
    const token = process.env[tokenEnvVar];
    if (!token) {
      return yield* new RemoteTransportError({
          code: "EMPTY_TOKEN",
          message: `Credential environment variable ${tokenEnvVar} is empty.`,
        });
    }
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.get(`${origin}/api/identity`).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new RemoteTransportError({
              code: "AUTH_FAILED",
              message: `Unable to verify token: ${error.message}`,
            }),
        ),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* new RemoteTransportError({
          code: "UNAUTHORIZED",
          status: response.status,
          message: "Credential was rejected by this profile.",
        });
    }
    yield* writeCliProfile(safeName, { url: origin, token });
    return { profile: safeName, authenticated: true as const };
  });

export const loginProfileWithDeviceFlow = (
  profileName: string,
  rawUrl: string,
): Effect.Effect<
  { readonly profile: string; readonly authenticated: true },
  RemoteTransportError,
  HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const safeName = yield* validateProfileName(profileName);
    const origin = yield* validateProfileOrigin(rawUrl);
    const client = yield* HttpClient.HttpClient;

    const postDevice = (endpointPath: string, body: Record<string, string>) =>
      Effect.gen(function* () {
        const response = yield* client
          .execute(
            HttpClientRequest.bodyJsonUnsafe(
              HttpClientRequest.post(`${origin}${endpointPath}`),
              body,
            ),
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new RemoteTransportError({
                  code: "DEVICE_AUTH_FAILED",
                  message: `Device login request failed: ${error.message}`,
                }),
            ),
          );
        const text = yield* response.text.pipe(
          Effect.mapError(
            (error) =>
              new RemoteTransportError({
                code: "DEVICE_AUTH_FAILED",
                message: `Unable to read device auth response: ${error.message}`,
              }),
          ),
        );
        const parsed = yield* Schema.decodeEffect(
          Schema.fromJsonString(DeviceCodeResponseSchema),
        )(text).pipe(
          Effect.mapError(
            (error) =>
              new RemoteTransportError({
                code: "DEVICE_AUTH_FAILED",
                message: `Malformed device auth response: ${error.message}`,
              }),
          ),
        );
        return { status: response.status, body: parsed };
      });

    const start = yield* postDevice("/api/auth/device/code", {
      client_id: "tx-agent-kit-cli",
    });
    if (start.status !== 200) {
      return yield* new RemoteTransportError({
          code: "DEVICE_AUTH_FAILED",
          status: start.status,
          message:
            start.body.error_description ?? "Device login could not start.",
        });
    }

    yield* Console.error(
      `Authorize this CLI at ${start.body.verification_uri_complete ?? start.body.verification_uri}. Code: ${start.body.user_code}`,
    );

    let intervalMs = Number(start.body.interval ?? 5) * 1000;
    const deadline = Date.now() + Number(start.body.expires_in ?? 0) * 1000;
    let token: string | undefined;

    while (Date.now() < deadline) {
      yield* Effect.sleep(Duration.millis(intervalMs));
      const result = yield* postDevice("/api/auth/device/token", {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: start.body.device_code ?? "",
        client_id: "tx-agent-kit-cli",
      });
      if (result.body.access_token) {
        token = result.body.access_token;
        break;
      }
      if (result.body.error === "slow_down") {
        intervalMs += 5000;
        continue;
      }
      if (result.body.error !== "authorization_pending") {
        return yield* new RemoteTransportError({
            code: result.body.error ?? "DEVICE_AUTH_FAILED",
            message:
              result.body.error_description ??
              result.body.error ??
              "Device login failed",
          });
      }
    }

    if (!token) {
      return yield* new RemoteTransportError({
          code: "DEVICE_AUTH_EXPIRED",
          message: "Device authorization expired.",
        });
    }

    yield* writeCliProfile(safeName, { url: origin, token });
    return { profile: safeName, authenticated: true as const };
  });
