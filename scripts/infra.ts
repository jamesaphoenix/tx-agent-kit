import { Console, Effect } from "effect";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import {
  LocalInfra,
  LocalRuntimeError,
  LocalRuntimeLive,
  WorktreeState,
} from "@tx-agent-kit/local-runtime";
import { errorText } from "@tx-agent-kit/runtime";
import { stopSharedInfrastructure } from "./worktree/infra";

const [action = "ensure", ...flags] = process.argv.slice(2);

const program = Effect.gen(function* () {
  const state = yield* WorktreeState;
  const infra = yield* LocalInfra;
  const root = yield* state.repositoryRoot();

  if (action === "ensure" && flags.length === 0) {
    yield* infra.ensureLocalInfra(root);
    yield* Console.log(JSON.stringify({ ready: true }));
    return;
  }

  if (action === "stop" && flags.length === 1 && flags[0] === "--yes") {
    const result = yield* Effect.tryPromise({
      try: () => stopSharedInfrastructure(root),
      catch: (cause) =>
        new LocalRuntimeError({
          code: "INFRA_STOP_FAILED",
          message: errorText(cause),
        }),
    });
    yield* Console.log(JSON.stringify(result));
    return;
  }

  return yield* new LocalRuntimeError({
    code: "USAGE_ERROR",
    message: "Usage: pnpm infra:ensure | pnpm infra:stop --yes",
  });
});

program.pipe(Effect.provide(LocalRuntimeLive), NodeRuntime.runMain);
