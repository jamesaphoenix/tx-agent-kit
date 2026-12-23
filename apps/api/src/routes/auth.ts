import type { createApplication } from "@tx-agent-kit/application";
import { failureResponse } from "@tx-agent-kit/runtime/errors";

const allowedOrganizationPaths = new Set([
  "/api/auth/organization/create",
  "/api/auth/organization/set-active",
  "/api/auth/organization/set-active-team",
]);

type Auth = ReturnType<typeof createApplication>["auth"];

/** Runs Better Auth, and answers 503 for every failure inside it. */
async function runAuth(request: Request, url: URL, auth: Auth): Promise<Response> {
  try {
    const response = await auth.handler(request);
    // The library answers a path that it does not know without the fields that every error has.
    if (response.status === 404 && response.body === null)
      return failureResponse("not_found", "There is no such sign-in route.");
    const signedOut = response.ok && url.pathname === "/api/auth/sign-out";
    // The library hides that it could not read or end a session: a sign-out still answers success,
    // and everything else 401. Reading the session once more shows it.
    const session =
      signedOut || response.status === 401
        ? await auth.api.getSession({ headers: request.headers })
        : null;
    if (response.status < 500 && !(signedOut && session)) return response;
  } catch {
    // The error quotes the failed query, so it goes no further.
  }
  return failureResponse("unavailable", "Sign-in is unavailable.");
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
