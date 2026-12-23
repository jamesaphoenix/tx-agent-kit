import { Effect } from "effect";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import {
  DevRuntime,
  LocalRuntimeLive,
  stopOnHangup,
} from "@tx-agent-kit/local-runtime";

stopOnHangup();
Effect.gen(function* () {
  const dev = yield* DevRuntime;
  yield* dev.startDevRuntime();
}).pipe(Effect.provide(LocalRuntimeLive), NodeRuntime.runMain);
