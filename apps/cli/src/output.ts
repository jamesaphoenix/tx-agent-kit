import type { LocalPersona } from "@tx-agent-kit/local-runtime";
import { Context, Effect, Layer, Option } from "effect";

export const CLI_VERSION = "0.1.0";

interface CliOutputWriterService {
  readonly writeStdout: (text: string) => Effect.Effect<void, never>;
  readonly writeStderr: (text: string) => Effect.Effect<void, never>;
}

export class CliOutputWriter extends Context.Service<
  CliOutputWriter,
  CliOutputWriterService
>()("@tx-agent-kit/cli/output/CliOutputWriter") {
  static readonly Live = Layer.succeed(this, {
    writeStdout: (text: string) =>
      Effect.sync(() => {
        process.stdout.write(text);
      }),
    writeStderr: (text: string) =>
      Effect.sync(() => {
        process.stderr.write(text);
      }),
  });
}

export interface SharedCliOptions {
  readonly json: boolean;
  readonly human: boolean;
  readonly org: Option.Option<string>;
  readonly workspace: Option.Option<string>;
  readonly profile: Option.Option<string>;
  readonly persona: LocalPersona;
  readonly yes: boolean;
  readonly dryRun: boolean;
}

export interface EmitOutputOptions<A> {
  readonly formatHuman?: (value: A) => string;
  /** False when the command is about to fail (for example a failing doctor). */
  readonly ok?: boolean;
}

export const emitCommandOutput = <A>(
  commandName: string,
  data: A,
  shared: SharedCliOptions,
  options: EmitOutputOptions<A> = {},
): Effect.Effect<void, never, CliOutputWriter> => {
  const { formatHuman, ok = true } = options;
  return Effect.gen(function* () {
    const writer = yield* CliOutputWriter;
    if (shared.human && !shared.json) {
      const rendered = formatHuman
        ? formatHuman(data)
        : JSON.stringify(data, null, 2);
      yield* writer.writeStdout(`${rendered}\n`);
      return;
    }
    const envelope = {
      ok,
      data,
      meta: {
        command: commandName,
        version: CLI_VERSION,
      },
    };
    yield* writer.writeStdout(`${JSON.stringify(envelope, null, 2)}\n`);
  });
};
