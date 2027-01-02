import type { Operation } from "@tx-agent-kit/application";
import type { JsonValue } from "@tx-agent-kit/runtime";
import { Effect, Option } from "effect";
import { Flag } from "effect/cli";
import { flagValue } from "../catalog";
import { CliExecution } from "../execution";
import { parseInputPayload } from "../input";
import { emitCommandOutput, type SharedCliOptions } from "../output";

export const inputFlag = Flag.String("input").pipe(
  Flag.optional,
  Flag.withDescription("JSON payload string, @file path, or - for stdin"),
);

/** The result as people read it. Below a page that is not the last, it says how to get the next one. */
const formatResult = (cursorFlag: string) => (result: JsonValue) => {
  const text = JSON.stringify(result, null, 2);
  return typeof result === "object" &&
    result !== null &&
    "nextCursor" in result &&
    typeof result.nextCursor === "string"
    ? `${text}\nMore rows: run this again with ${cursorFlag}${result.nextCursor}`
    : text;
};

export interface RunOperationRequest {
  readonly label: string;
  readonly operation: Operation;
  readonly shared: SharedCliOptions;
  readonly input: Option.Option<string>;
  readonly fields: ReadonlyArray<readonly [name: string, value: string]>;
  /** How this command takes a cursor, up to the value itself. */
  readonly cursorFlag: string;
}

/** Run one operation: `--input` first, then single-field flags, then `--org` and `--workspace`. */
export const runOperation = ({
  label,
  operation,
  shared,
  input,
  fields,
  cursorFlag,
}: RunOperationRequest) =>
  Effect.gen(function* () {
    const payload = {
      ...(yield* parseInputPayload(input)),
      ...Object.fromEntries(
        fields.map(([name, text]) => [name, flagValue(operation, name, text)]),
      ),
      ...(Option.isSome(shared.org) ? { tenantId: shared.org.value } : {}),
      ...(Option.isSome(shared.workspace) ? { workspaceId: shared.workspace.value } : {}),
    };
    const exec = yield* CliExecution;
    const result = yield* exec.executeOperation(operation, payload, {
      profile: Option.getOrUndefined(shared.profile),
      persona: shared.persona,
      yes: shared.yes,
      dryRun: shared.dryRun,
    });
    yield* emitCommandOutput(label, result, shared, {
      formatHuman: formatResult(cursorFlag),
    });
  });
