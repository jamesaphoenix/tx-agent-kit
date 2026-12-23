import { operationsById } from "@tx-agent-kit/application";
import { isLocalhostUrl, type DomainError } from "@tx-agent-kit/runtime";
import { Console, Duration, Effect, Result, Schema, type FileSystem, type Path } from "effect";
import { HttpClientRequest, type HttpClient } from "effect/http";
import { RemoteTransportError } from "./errors";
import { validateProfileName, writeCliProfile, type CliProfile } from "./profiles";
import { decodeResult, executeInternalRemoteOperation, requestJson } from "./transport";

const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optional(Schema.String),
  /** Both in seconds. */
  interval: Schema.Number,
  expires_in: Schema.Number,
});
const DeviceToken = Schema.Struct({ access_token: Schema.String });

const validateProfileOrigin = (
  rawUrl: string,
): Effect.Effect<string, RemoteTransportError> =>
  Effect.gen(function* () {
    const parsed = URL.parse(rawUrl);
    if (!parsed)
      return yield* new RemoteTransportError({
        code: "INVALID_URL",
        message: `Invalid profile URL: ${rawUrl}`,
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

interface SavedLogin {
  readonly profile: string;
  readonly authenticated: true;
}

const saveLogin = (
  profile: string,
  login: CliProfile,
): Effect.Effect<SavedLogin, RemoteTransportError, FileSystem.FileSystem | Path.Path> =>
  Effect.as(writeCliProfile(profile, login), { profile, authenticated: true });

export const loginProfileWithTokenEnv = (
  profileName: string,
  rawUrl: string,
  tokenEnvVar: string,
): Effect.Effect<
  SavedLogin,
  RemoteTransportError,
  HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const profile = yield* validateProfileName(profileName);
    const url = yield* validateProfileOrigin(rawUrl);
    const token = process.env[tokenEnvVar];
    if (!token) {
      return yield* new RemoteTransportError({
        code: "EMPTY_TOKEN",
        message: `Credential environment variable ${tokenEnvVar} is empty.`,
      });
    }
    yield* executeInternalRemoteOperation(url, token, operationsById.identity, {}).pipe(
      Effect.mapError(
        ({ code, status, message }) =>
          new RemoteTransportError({
            code,
            status,
            message: `The credential was not saved. ${message}`,
          }),
      ),
    );
    return yield* saveLogin(profile, { url, token });
  });

export const loginProfileWithDeviceFlow = (
  profileName: string,
  rawUrl: string,
): Effect.Effect<
  SavedLogin,
  RemoteTransportError | DomainError,
  HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const profile = yield* validateProfileName(profileName);
    const url = yield* validateProfileOrigin(rawUrl);
    const post = (path: string, body: Readonly<Record<string, string>>) =>
      requestJson(
        "the device login",
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post(`${url}/api/auth/device/${path}`),
          { client_id: "tx-agent-kit-cli", ...body },
        ),
      );

    const device = yield* decodeResult(DeviceCode, yield* post("code", {}));
    yield* Console.error(
      `Authorize this CLI at ${device.verification_uri_complete ?? device.verification_uri}. Code: ${device.user_code}`,
    );

    const askForToken = post("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    });
    const { access_token: token } = yield* Effect.gen(function* () {
      let seconds = device.interval;
      while (true) {
        yield* Effect.sleep(Duration.seconds(seconds));
        const answer = yield* Effect.result(askForToken);
        if (Result.isSuccess(answer)) return yield* decodeResult(DeviceToken, answer.success);
        if (answer.failure.code === "slow_down") seconds += 5;
        else if (answer.failure.code !== "authorization_pending") return yield* answer.failure;
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(device.expires_in),
        orElse: () =>
          Effect.fail(
            new RemoteTransportError({
              code: "DEVICE_AUTH_EXPIRED",
              message: "Device authorization expired.",
            }),
          ),
      }),
    );
    return yield* saveLogin(profile, { url, token });
  });
