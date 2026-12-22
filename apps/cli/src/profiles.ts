import { homedir } from "node:os";
import { Effect, FileSystem, Path, Schema } from "effect";
import { RemoteTransportError } from "./errors";

const CliProfileSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
});
export type CliProfile = typeof CliProfileSchema.Type;

export const validateProfileName = (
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
