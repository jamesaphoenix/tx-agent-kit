/**
 * Claim a logical ownership handle for standalone worker processes.
 * Returns an idempotent async release function.
 */
export async function ownNativeRuntime(): Promise<() => Promise<void>> {
  let released = false;
  return async () => {
    if (released) return;
    released = true;
  };
}
