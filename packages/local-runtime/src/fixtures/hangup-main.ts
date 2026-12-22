// Runs a supervised child with stopOnHangup until a signal arrives; see process.test.ts.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect, FileSystem } from "effect";
import { LocalRuntimeLive, ProcessSupervisor, stopOnHangup } from "../index.ts";

const [pidFile] = process.argv.slice(2);
if (pidFile === undefined) throw new Error("usage: hangup-main.ts <pid-file>");

stopOnHangup();
Effect.scoped(
  Effect.gen(function* () {
    const proc = yield* ProcessSupervisor;
    const child = yield* proc.spawnSupervised(
      "sleeper",
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { stdio: "ignore", shutdownTimeoutMs: 500 },
    );
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(pidFile, String(child.pid));
    return yield* Effect.never;
  }),
).pipe(Effect.provide(LocalRuntimeLive), NodeRuntime.runMain);
