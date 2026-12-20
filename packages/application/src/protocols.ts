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
  {
    path: "/v1/email/feedback",
    authentication: "HMAC-SHA256 signed 30-day email feedback token",
    reason: "Token-only 1-click email feedback link",
  },
  {
    path: "/v1/private/feedback/*",
    authentication: "Bearer FEEDBACK_API_TOKEN (SHA-256 constant-time)",
    reason: "Private multi-app Feedback Growth Hub API for feedback-hub MCP and weekly digest",
  },
] as const;
