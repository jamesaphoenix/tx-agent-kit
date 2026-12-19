import { expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { ownNativeRuntime, assertNativeStopped } from "./native-runtime-lock";

it("allows native processes to start together after brief registration contention", async () => {
  const root = await mkdtemp(join(tmpdir(), "tx-native-start-"));
  const state = join(root, "state");
  await mkdir(state);
  const release = await lock(state, { realpath: false });
  const timer = setTimeout(() => {
    void release();
  }, 100);
  try {
    const stop = await ownNativeRuntime(root);
    await expect(assertNativeStopped(root)).rejects.toThrow(
      "Stop this worktree's native workers",
    );
    await stop();
    await expect(assertNativeStopped(root)).resolves.toBeUndefined();
  } finally {
    clearTimeout(timer);
    await release().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
it("still refuses to start during a held setup gate without a live dev runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "tx-native-configure-"));
  const state = join(root, "state");
  await mkdir(state);
  const release = await lock(state, { realpath: false });
  try {
    await expect(ownNativeRuntime(root)).rejects.toThrow("being configured");
  } finally {
    await release();
    await rm(root, { recursive: true, force: true });
  }
});
it("can attach to its verified active dev runtime without releasing that runtime's gate", async () => {
  const root = await mkdtemp(join(tmpdir(), "tx-native-dev-"));
  const state = join(root, "state");
  await mkdir(state);
  await writeFile(
    join(state, "runtime.json"),
    JSON.stringify({ root, pid: process.pid }),
  );
  const release = await lock(state, { realpath: false });
  try {
    const stop = await ownNativeRuntime(root);
    await stop();
    await expect(
      lock(state, { realpath: false, retries: 0 }),
    ).rejects.toMatchObject({ code: "ELOCKED" });
  } finally {
    await release();
    await rm(root, { recursive: true, force: true });
  }
});
