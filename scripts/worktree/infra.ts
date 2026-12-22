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
import { assertNativeStopped } from "../native-runtime-lock";

/** Explicit host operation, never called by worktree stop/remove. */
export async function stopSharedInfrastructure(root: string) {
  return withSharedLock(root, "registry", async () => {
    for (const context of await registeredContexts(root)) {
      if (await activeRuntime(context.root)) {
        throw new Error(
          "Shared infrastructure is in use by an active worktree",
        );
      }
      if (await check(join(context.root, "state"), { realpath: false })) {
        throw new Error(
          "Shared infrastructure is in use by a CLI/setup process",
        );
      }
      await assertNativeStopped(context.root);
    }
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
