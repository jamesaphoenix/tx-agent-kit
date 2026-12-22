import { rm } from "node:fs/promises";
import { join } from "node:path";
import { check } from "proper-lockfile";
import {
  activeRuntime,
  readWorktreeContext,
  registeredContexts,
  repositoryIdentity,
  stopSharedDatabase,
  withSharedLock,
  type WorktreeContext,
} from "@tx-agent-kit/local-runtime";

/** Whether `pnpm dev` runs in this checkout, or a command works on its data. */
export const isWorktreeInUse = async (root: string) => {
  const isLocked = (path: string) => check(join(root, path), { realpath: false });
  return (
    (await activeRuntime(root)) !== undefined ||
    (await isLocked("state/dev")) ||
    (await isLocked("state"))
  );
};

/** Explicit host operation, never called by worktree stop/remove. */
export async function stopSharedInfrastructure(root: string) {
  return withSharedLock(root, "registry", async () => {
    for (const context of await registeredContexts(root))
      if (await isWorktreeInUse(context.root))
        throw new Error(`Shared infrastructure is in use by ${context.root}`);
    await stopSharedDatabase(root);
    return { stopped: true, dataRetained: true };
  });
}

export async function unregisterWorktree(
  root: string,
  saved?: WorktreeContext,
) {
  const identity = await repositoryIdentity(saved?.primary ?? root);
  const context = saved ?? (await readWorktreeContext(root));
  if (context) {
    await rm(join(identity.shared, "worktrees", `${context.id}.json`), {
      force: true,
    });
  }
}
