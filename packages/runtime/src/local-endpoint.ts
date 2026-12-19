import { isLocalhostUrl } from "./url";

/** Validate local endpoint identity before forwarding credentials or attaching another runtime. */
export async function assertLocalEndpoint(
  endpoint: string,
  worktreeId: string,
  path = "/api/health",
) {
  const url = new URL(endpoint);
  if (!isLocalhostUrl(url, { requireHttp: true, allowCredentials: false }))
    throw new Error("Expected a local worktree endpoint");
  const response = await fetch(new URL(path, url), {
    signal: AbortSignal.timeout(3000),
    redirect: "error",
  });
  if (!response.ok || response.headers.get("x-tx-worktree") !== worktreeId)
    throw new Error(
      "Local endpoint belongs to another worktree or is not ready; no credentials were forwarded",
    );
}
