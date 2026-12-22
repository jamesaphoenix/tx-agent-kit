import type { AppEnv } from "@tx-agent-kit/runtime";

/** Limits writes per caller. Returns a response only when the caller is over the limit. */
export async function rateLimit(
  request: Request,
  env: Pick<AppEnv, "RATE_LIMITER">,
  key: string,
): Promise<Response | undefined> {
  if (!env.RATE_LIMITER || request.method === "GET" || request.method === "HEAD") {
    return undefined;
  }
  const { success } = await env.RATE_LIMITER.limit({ key });
  return success
    ? undefined
    : Response.json({ error: "Too many requests" }, { status: 429 });
}
