import { mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { Schema } from "effect";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import { assertWorktreeAvailable } from "@tx-agent-kit/local-runtime/state";
const decodeRuntimeOwner = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.NullOr(Schema.Struct({ root: Schema.String, pid: Schema.Number })),
  ),
);
/** A native-<pid>.json marker written by ownNativeRuntime. */
export const decodePidFile = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Number })),
);
export async function ownNativeRuntime(root = process.cwd()) {
  await assertWorktreeAvailable(root);
  const state = join(root, "state");
  await mkdir(state, { recursive: true });
  let release: (() => Promise<void>) | undefined;
  try {
    release = await lock(state, {
      realpath: false,
      retries: { retries: 20, factor: 1, minTimeout: 50, maxTimeout: 50 },
    });
  } catch (error) {
    if (causeCode(error) !== "ELOCKED") throw error;
    const active = decodeRuntimeOwner(
      await readFile(join(state, "runtime.json"), "utf8").catch(() => "null"),
    );
    if (!active || active.root !== root)
      throw new Error(
        "This worktree is being configured or its development runtime is still starting",
      );
    process.kill(active.pid, 0); // A live dev runtime already prevents concurrent setup.
  }
  const path = join(state, `native-${process.pid}.json`);
  try {
    await assertWorktreeAvailable(root);
    await writeFile(path, JSON.stringify({ pid: process.pid }), { flag: "wx" });
  } finally {
    await release?.();
  }
  return async () => {
    await rm(path, { force: true });
  };
}
export async function assertNativeStopped(root: string) {
  const { readdir } = await import("node:fs/promises");
  for (const file of await readdir(join(root, "state"))) {
    if (!/^native-\d+\.json$/.test(file)) continue;
    const path = join(root, "state", file);
    const value = decodePidFile(await readFile(path, "utf8"));
    try {
      process.kill(value.pid, 0);
    } catch (error) {
      if (causeCode(error) === "ESRCH") {
        await rm(path, { force: true });
        continue;
      }
      throw error;
    }
    throw new Error(
      "Stop this worktree's native workers and dispatcher before changing setup",
    );
  }
}
