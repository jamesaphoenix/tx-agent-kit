import type { AppEnv } from "@tx-agent-kit/runtime";

/** Names the worktree behind a local server, so a test can tell it reached the right one. */
export function localIdentity(
  response: Response,
  env: Pick<AppEnv, "ENVIRONMENT" | "WORKTREE_ID">,
): Response {
  if (env.ENVIRONMENT !== "local" || !env.WORKTREE_ID) return response;
  const headers = new Headers(response.headers);
  headers.set("x-tx-worktree", env.WORKTREE_ID);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
