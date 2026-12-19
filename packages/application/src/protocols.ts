/** Protocol routes retain their own authentication and never become business SDK/MCP tools. */
export const protocolRoutes = [
  {
    path: "/api/auth/*",
    authentication: "Better Auth session/device/OAuth protocol",
    reason: "Authentication and credential exchange",
  },
  {
    path: "/.well-known/*",
    authentication: "Public discovery metadata",
    reason: "OAuth authorisation and protected resource metadata",
  },
  {
    path: "/api/billing/webhook",
    authentication: "Stripe signature",
    reason: "Signed provider callbacks",
  },
  {
    path: "/api/internal/native/*",
    authentication:
      "Native bridge shared secret and canonical event validation",
    reason: "Native worker protocol",
  },
  { path: "/api/health", authentication: "Public", reason: "Health probe" },
  {
    path: "/api/identity",
    authentication: "Current credential",
    reason: "Credential identity bootstrap",
  },
  {
    path: "/api/capabilities",
    authentication: "Current credential plus selected context",
    reason: "Authorised business operation discovery",
  },
  {
    path: "/api/unsubscribe/:tenantId/:token",
    authentication: "Unsubscribe token",
    reason: "Token-only email link",
  },
] as const;
