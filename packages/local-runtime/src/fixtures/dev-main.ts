// Holds locks and supervises a child until something stops it, as `pnpm dev` does; see process.test.ts.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect, FileSystem } from "effect";
import { LocalRuntimeLive, ProcessSupervisor, stopOnHangup } from "../index.ts";

const [pidFile, ...directories] = process.argv.slice(2);
if (pidFile === undefined)
  throw new Error("usage: dev-main.ts <pid-file> <directories to lock>");

stopOnHangup();
Effect.scoped(
  Effect.gen(function* () {
    const proc = yield* ProcessSupervisor;
    for (const directory of directories)
      yield* proc.acquireDirectoryLock(directory, { staleMs: 2_000 });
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
