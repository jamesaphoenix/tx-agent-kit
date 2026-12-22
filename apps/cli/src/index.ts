import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect, Exit } from "effect";
import { CliLiveLayer, runCliMain } from "./cli";
import { consumeDisposeTimedOut } from "./local";

// Keep vendor/runtime diagnostics off the machine-readable stdout channel.
console.log = <
  Values extends readonly (
    | string
    | number
    | boolean
    | object
    | null
    | undefined
  )[],
>(
  ...values: Values
) => console.error(...values);

runCliMain().pipe(
  Effect.provide(CliLiveLayer),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      const code = Exit.isFailure(exit)
        ? 1
        : typeof process.exitCode === "number"
          ? process.exitCode
          : 0;
      if (consumeDisposeTimedOut()) {
        process.stdout.write("", () => {
          process.stderr.write("", () => {
            process.exit(code);
          });
        });
        const force = setTimeout(() => process.exit(code), 250);
        force.unref?.();
        return;
      }
      onExit(code);
    },
  }),
);
