import { randomBytes } from "node:crypto";
import { Effect, Option, Schema, type FileSystem } from "effect";
import { LocalRuntimeError, isPlatformNotFound } from "./errors.ts";

/** Creates a folder and its parents, for this user only. */
export const makePrivateDirectory = (
  fs: FileSystem.FileSystem,
  directory: string,
) => fs.makeDirectory(directory, { recursive: true, mode: 0o700 });

export const readFileIfExists = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.readFileString(filePath).pipe(
    Effect.map(Option.some),
    Effect.catchIf(isPlatformNotFound, () =>
      Effect.succeed(Option.none<string>()),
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
) =>
  Effect.gen(function* () {
    const temporary = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
    yield* fs.writeFileString(temporary, text, { mode: 0o600, flag: "wx" });
    yield* fs
      .rename(temporary, filePath)
      .pipe(
        Effect.tapError(() =>
          Effect.ignore(fs.remove(temporary, { force: true }), {
            log: "Warn",
            message: `${temporary} was not removed`,
          }),
        ),
      );
  });

/** Writes `directory/name` in one step. Indented, because people open these files too. */
export const atomicWriteJson = <S extends Schema.Top>(
  fs: FileSystem.FileSystem,
  target: { readonly directory: string; readonly name: string },
  schema: S,
  value: S["Type"],
) =>
  Effect.gen(function* () {
    yield* makePrivateDirectory(fs, target.directory);
    const text = yield* Effect.orDie(
      Schema.encodeEffect(Schema.fromJsonString(schema, { space: 2 }))(value),
    );
    yield* atomicWriteText(fs, `${target.directory}/${target.name}`, `${text}\n`);
  });
