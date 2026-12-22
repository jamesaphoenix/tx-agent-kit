import type { createApplication } from "@tx-agent-kit/application";

const allowedOrganizationPaths = new Set([
  "/api/auth/organization/create",
  "/api/auth/organization/set-active",
  "/api/auth/organization/set-active-team",
]);

/** Hands /api/auth to Better Auth, except the paths our own operations replace. */
export function handleAuth(
  request: Request,
  url: URL,
  auth: ReturnType<typeof createApplication>["auth"],
) {
  if (url.pathname.startsWith("/api/auth/api-key/"))
    return Response.json(
      {
        code: "forbidden",
        message: "Manage scoped API keys through organization settings.",
      },
      { status: 403 },
    );
  if (
    url.pathname.startsWith("/api/auth/organization/") &&
    !allowedOrganizationPaths.has(url.pathname)
  )
    return Response.json(
      {
        code: "forbidden",
        message:
          "Use the organization application API for management operations.",
      },
      { status: 403 },
    );
  if (url.pathname.startsWith("/api/auth/"))
    return auth.handler(request);
  return undefined;
}
