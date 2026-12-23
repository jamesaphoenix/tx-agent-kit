import type { createApplication } from "@tx-agent-kit/application";
import { failure, failureResponse } from "@tx-agent-kit/runtime/errors";

const allowedOrganizationPaths = new Set([
  "/api/auth/organization/create",
  "/api/auth/organization/set-active",
  "/api/auth/organization/set-active-team",
]);

type Auth = ReturnType<typeof createApplication>["auth"];

/** Runs Better Auth, and throws every failure inside it. */
async function runAuth(request: Request, url: URL, auth: Auth): Promise<Response> {
  const response = await auth.handler(request);
  // The library answers a path that it does not know without the fields that every error has.
  if (response.status === 404 && response.body === null)
    return failureResponse("not_found", "There is no such sign-in route.");
  if (response.status >= 500)
    throw failure("unavailable", `Sign-in answered ${response.status}: ${await response.text()}`);
  const signedOut = response.ok && url.pathname === "/api/auth/sign-out";
  // The library hides that it could not read or end a session: a sign-out still answers success, and
  // everything else 401. Reading the session once more shows it.
  if (signedOut || response.status === 401) {
    const session = await auth.api.getSession({ headers: request.headers });
    if (signedOut && session) throw failure("unavailable", "The sign-out did not end the session.");
  }
  return response;
}

/** Hands /api/auth to Better Auth, except the paths our own operations replace. */
export function handleAuth(request: Request, url: URL, auth: Auth, caller: string) {
  if (url.pathname.startsWith("/api/auth/api-key/"))
    return failureResponse(
      "forbidden",
      "Manage scoped API keys through organization settings.",
    );
  if (
    url.pathname.startsWith("/api/auth/organization/") &&
    !allowedOrganizationPaths.has(url.pathname)
  )
    return failureResponse(
      "forbidden",
      "Use the organization application API for management operations.",
    );
  if (!url.pathname.startsWith("/api/auth/")) return undefined;
  const headers = new Headers(request.headers);
  // Better Auth limits sign-in by the address in this header, where a visitor can write anything.
  headers.set("x-forwarded-for", caller);
  return runAuth(new Request(request, { headers }), url, auth);
}
