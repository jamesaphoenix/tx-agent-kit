import type { JsonValue } from "@tx-agent-kit/runtime";
import { Effect, FileSystem, Option, Schema, Stdio, Stream } from "effect";
import { CliCommandError } from "./errors";

const readStdinText = (): Effect.Effect<
  string,
  CliCommandError,
  Stdio.Stdio
> =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    return yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(
        (error) =>
          new CliCommandError({
            code: "STDIN_READ_FAILED",
            message: `Failed reading stdin: ${error.message}`,
          }),
      ),
    );
  });

export const parseInputPayload = (
  rawInputOption: Option.Option<string>,
): Effect.Effect<
  Record<string, JsonValue | undefined>,
  CliCommandError,
  FileSystem.FileSystem | Stdio.Stdio
> =>
  Effect.gen(function* () {
    if (Option.isNone(rawInputOption)) return {};
    const spec = rawInputOption.value;
    let text: string;
    if (spec === "-") {
      text = yield* readStdinText();
    } else if (spec.startsWith("@")) {
      const fs = yield* FileSystem.FileSystem;
      const filePath = spec.slice(1);
      text = yield* fs.readFileString(filePath, "utf8").pipe(
        Effect.mapError(
          (error) =>
            new CliCommandError({
              code: "INPUT_FILE_FAILED",
              message: `Failed reading input file ${filePath}: ${error.message}`,
            }),
        ),
      );
    } else {
      text = spec;
    }
    const decoded = yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(text).pipe(
      Effect.mapError(
        (error) =>
          new CliCommandError({
            code: "INVALID_JSON_INPUT",
            message: `Invalid JSON input: ${error.message}`,
          }),
      ),
    );
    return { ...decoded };
  });
