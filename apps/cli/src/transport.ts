import { homedir } from "node:os";
import { Console, Duration, Effect, FileSystem, Path, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  Capability,
  type Access,
  type Effects,
  type Surface,
} from "@tx-agent-kit/application";
import { isLocalhostUrl, type JsonValue } from "@tx-agent-kit/runtime";

export class RemoteTransportError extends Schema.TaggedError<RemoteTransportError>()(
  "RemoteTransportError",
  {
    code: Schema.String,
    status: Schema.optional(Schema.Number),
    message: Schema.String,
  },
) {}

const CliProfileSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
});
type CliProfile = typeof CliProfileSchema.Type;

interface CliOperation {
  readonly id: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly group: string;
  readonly access: Access;
  readonly effects: Effects;
  readonly module?: string | undefined;
  readonly public?: boolean | undefined;
  readonly surfaces?: Partial<Record<Surface, string>> | undefined;
  readonly protocol?: string | undefined;
  readonly input: Schema.Top & {
    readonly DecodingServices: never;
    readonly fields: Schema.Struct.Fields;
  };
  readonly output: Schema.Top;
}

/** Operation inputs are plain JSON structs: a validated input re-read as a JSON record. */
export const JsonInputRecordSchema = Schema.Record(
  Schema.String,
  Schema.UndefinedOr(Schema.Json),
);

const RemoteErrorBodySchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});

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

const isCliExposed = (operation: CliOperation): boolean =>
  !operation.surfaces?.cli && !operation.protocol && !operation.surfaces?.api;

const validateProfileName = (
  name: string,
): Effect.Effect<string, RemoteTransportError> =>
  /^[a-z][a-z0-9-]*$/.test(name)
    ? Effect.succeed(name)
    : Effect.fail(
        new RemoteTransportError({
          code: "INVALID_PROFILE",
          message: `Invalid profile name: ${name}`,
        }),
      );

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

const profileFilePath = (path: Path.Path, name: string): string =>
  path.join(homedir(), ".config/tx-agent-kit", `${name}.json`);

export const readCliProfile = (
  profileName: string,
): Effect.Effect<
  CliProfile,
  RemoteTransportError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const safeName = yield* validateProfileName(profileName);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filePath = profileFilePath(path, safeName);
    const raw = yield* fs.readFileString(filePath, "utf8").pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "PROFILE_NOT_FOUND",
            message: `Unable to read profile '${safeName}': ${error.message}`,
          }),
      ),
    );
    return yield* Schema.decodeEffect(Schema.fromJsonString(CliProfileSchema))(
      raw,
    ).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "INVALID_PROFILE",
            message: `Profile '${safeName}' is malformed: ${error.message}`,
          }),
      ),
    );
  });

export const writeCliProfile = (
  profileName: string,
  profile: CliProfile,
): Effect.Effect<
  void,
  RemoteTransportError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const safeName = yield* validateProfileName(profileName);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(homedir(), ".config/tx-agent-kit");
    yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "FS_ERROR",
            message: `Unable to create profile directory: ${error.message}`,
          }),
      ),
    );
    const encoded = yield* Schema.encodeEffect(
      Schema.fromJsonString(CliProfileSchema),
    )(profile).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "ENCODE_ERROR",
            message: `Unable to serialize profile: ${error.message}`,
          }),
      ),
    );
    const file = profileFilePath(path, safeName);
    // The create mode does not apply to a file that already exists: tighten it before the token
    // is written, so a profile left at 0644 never holds a world-readable bearer token.
    const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      yield* fs.chmod(file, 0o600).pipe(
        Effect.mapError(
          (error) =>
            new RemoteTransportError({
              code: "FS_ERROR",
              message: `Unable to restrict profile '${safeName}' permissions: ${error.message}`,
            }),
        ),
      );
    }
    yield* fs
      .writeFileString(file, `${encoded}\n`, {
        mode: 0o600,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new RemoteTransportError({
              code: "FS_ERROR",
              message: `Unable to write profile '${safeName}': ${error.message}`,
            }),
        ),
      );
  });

export const deleteCliProfile = (
  profileName: string,
): Effect.Effect<
  void,
  RemoteTransportError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const safeName = yield* validateProfileName(profileName);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.remove(profileFilePath(path, safeName)).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "PROFILE_DELETE_FAILED",
            message: `Unable to remove profile '${safeName}': ${error.message}`,
          }),
      ),
    );
  });

const buildOperationUrl = (
  baseUrl: string,
  operation: CliOperation,
  validatedInput: Readonly<Record<string, JsonValue | undefined>>,
): Effect.Effect<{ readonly url: string; readonly pathKeys: ReadonlySet<string> }, RemoteTransportError> =>
  Effect.gen(function* () {
    const pathKeys = new Set<string>();
    const missing: string[] = [];
    const resolvedPath = operation.path.replace(
      /:([a-zA-Z]+)/g,
      (_match, key: string) => {
        pathKeys.add(key);
        const value = validatedInput[key];
        if (typeof value !== "string" && typeof value !== "number") {
          missing.push(key);
          return "";
        }
        return encodeURIComponent(String(value));
      },
    );
    if (missing.length > 0) {
      return yield* new RemoteTransportError({
          code: "invalid",
          status: 400,
          message: `Missing required path parameter(s): ${missing.join(", ")}`,
        });
    }
    const target = yield* Effect.try({
      try: () => new URL(resolvedPath, baseUrl),
      catch: () =>
        new RemoteTransportError({
          code: "INVALID_URL",
          message: `Invalid request URL for ${operation.id}`,
        }),
    });
    if (operation.method === "GET") {
      for (const [key, value] of Object.entries(validatedInput)) {
        if (pathKeys.has(key) || value === undefined || value === null) continue;
        target.searchParams.set(
          key,
          typeof value === "object" ? JSON.stringify(value) : String(value),
        );
      }
    }
    return { url: target.toString(), pathKeys };
  });

export const executeInternalRemoteOperation = (
  baseUrl: string,
  token: string,
  operation: CliOperation,
  rawInput: Readonly<Record<string, JsonValue | undefined>>,
): Effect.Effect<JsonValue, RemoteTransportError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const validatedRecord = yield* Schema.decodeUnknownEffect(operation.input)(
      rawInput,
    ).pipe(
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
    const { url, pathKeys } = yield* buildOperationUrl(
      baseUrl,
      operation,
      validatedRecord,
    );

    let request = HttpClientRequest.make(operation.method)(url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("accept", "application/json"),
    );

    if (operation.method !== "GET" && operation.method !== "DELETE") {
      const payloadEntries = Object.entries(validatedRecord).filter(
        ([key, value]) => !pathKeys.has(key) && value !== undefined,
      );
      const bodyObject: Record<string, JsonValue> = {};
      for (const [key, value] of payloadEntries) {
        if (value !== undefined) bodyObject[key] = value;
      }
      request = HttpClientRequest.bodyJsonUnsafe(request, bodyObject);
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
  operation: CliOperation,
  rawInput: Readonly<Record<string, JsonValue | undefined>>,
): Effect.Effect<JsonValue, RemoteTransportError, HttpClient.HttpClient> =>
  !isCliExposed(operation)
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
