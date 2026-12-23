import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect, Exit } from "effect";
import { CliLiveLayer, runCliMain } from "./cli";

// Stdout holds only the answer, so whatever a library prints goes to stderr.
console.log = console.error;

runCliMain().pipe(
  Effect.provide(CliLiveLayer),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    teardown: (exit) => {
      const code = Exit.isFailure(exit) ? 1 : (process.exitCode ?? 0);
      // Exits even when a connection is still open, once everything printed has been written.
      process.stdout.write("", () =>
        process.stderr.write("", () => process.exit(code)),
      );
    },
  }),
);
