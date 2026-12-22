import type { AppEnv } from "@tx-agent-kit/runtime";

/** Uptime check. It needs no database, so it answers while the database is down. */
export function handleHealth(
  request: Request,
  env: Pick<AppEnv, "RELEASE_COMMIT">,
): Response | undefined {
  const url = new URL(request.url);
  if (
    url.pathname === "/health" &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    const payload = JSON.stringify({
      status: "ok",
      commit: env.RELEASE_COMMIT ?? "dev",
      provider: "postgres",
      runtime: "node",
    });
    return new Response(request.method === "HEAD" ? null : payload, {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload, "utf8")),
      },
    });
  }
  return undefined;
}
