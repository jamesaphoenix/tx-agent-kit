import { randomBytes } from "node:crypto";
import { Effect, Option, Schema, type FileSystem } from "effect";
import { LocalRuntimeError, isPlatformNotFound } from "./errors.ts";

/** Creates a folder and its parents, for this user only. */
export const makePrivateDirectory = (
  fs: FileSystem.FileSystem,
  directory: string,
): Effect.Effect<void, LocalRuntimeError> =>
  fs.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(
    Effect.mapError(
      (error) =>
        new LocalRuntimeError({
          code: "FS_MKDIR_FAILED",
          message: `Failed to create ${directory}: ${error.message}`,
        }),
    ),
  );

export const readFileIfExists = (
  fs: FileSystem.FileSystem,
  filePath: string,
): Effect.Effect<Option.Option<string>, LocalRuntimeError> =>
  fs.readFileString(filePath, "utf8").pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      isPlatformNotFound(error)
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(
            new LocalRuntimeError({
              code: "FS_READ_FAILED",
              message: `Failed to read ${filePath}: ${error.message}`,
            }),
          ),
    ),
  );

export const decodeJsonText = <S extends Schema.Top>(
  schema: S,
  text: string,
  label: string,
): Effect.Effect<S["Type"], LocalRuntimeError, S["DecodingServices"]> =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError(
      (error) =>
        new LocalRuntimeError({
          code: "INVALID_JSON",
          message: `Invalid ${label}: ${error.message}`,
        }),
    ),
  );

/** Replaces a private file in one step, so a reader never sees half of it. */
export const atomicWriteText = (
  fs: FileSystem.FileSystem,
  filePath: string,
  text: string,
): Effect.Effect<void, LocalRuntimeError> =>
  Effect.gen(function* () {
    const temporary = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
    yield* fs
      .writeFileString(temporary, text, { mode: 0o600, flag: "wx" })
      .pipe(
        Effect.mapError(
          (error) =>
            new LocalRuntimeError({
              code: "FS_WRITE_FAILED",
              message: `Failed to write temporary file ${temporary}: ${error.message}`,
            }),
        ),
      );
    yield* fs.rename(temporary, filePath).pipe(
      Effect.tapError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "FS_RENAME_FAILED",
            message: `Failed to replace ${filePath}: ${error.message}`,
          }),
      ),
    );
  });

/** Writes `directory/name` in one step. Indented, because people open these files too. */
export const atomicWriteJson = <S extends Schema.Top>(
  fs: FileSystem.FileSystem,
  directory: string,
  name: string,
  schema: S,
  value: S["Type"],
): Effect.Effect<void, LocalRuntimeError, S["EncodingServices"]> =>
  Effect.gen(function* () {
    yield* makePrivateDirectory(fs, directory);
    const text = yield* Schema.encodeEffect(
      Schema.fromJsonString(schema, { space: 2 }),
    )(value).pipe(
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "JSON_ENCODE_FAILED",
            message: `Failed to encode ${name}: ${error.message}`,
          }),
      ),
    );
    yield* atomicWriteText(fs, `${directory}/${name}`, `${text}\n`);
  });
