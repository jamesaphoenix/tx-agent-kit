import { homedir } from "node:os";
import { join } from "node:path";
import { project } from "@tx-agent-kit/config";
import { isPlatformNotFound } from "@tx-agent-kit/local-runtime";
import { Context, Effect, FileSystem, Path, Schema } from "effect";
import { RemoteTransportError } from "./errors";

/** Where this product keeps its named logins. Tests provide a temporary folder instead. */
export const ProfileFolder = Context.Reference<string>(
  "@tx-agent-kit/cli/profiles/ProfileFolder",
  { defaultValue: () => join(homedir(), ".config", project.slug) },
);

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

const profileFile = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(yield* ProfileFolder, `${name}.json`);
  });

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
    const file = yield* profileFile(safeName);
    const raw = yield* fs.readFileString(file, "utf8").pipe(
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
    const folder = yield* ProfileFolder;
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(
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
    const file = yield* profileFile(safeName);
    // The create mode does not apply to a file that already exists: tighten it before the token
    // is written, so a profile left at 0644 never holds a world-readable bearer token.
    yield* fs.chmod(file, 0o600).pipe(
      Effect.catchIf(isPlatformNotFound, () => Effect.void),
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "FS_ERROR",
            message: `Unable to restrict profile '${safeName}' permissions: ${error.message}`,
          }),
      ),
    );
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
    yield* fs.remove(yield* profileFile(safeName)).pipe(
      Effect.mapError(
        (error) =>
          new RemoteTransportError({
            code: "PROFILE_DELETE_FAILED",
            message: `Unable to remove profile '${safeName}': ${error.message}`,
          }),
      ),
    );
  });
