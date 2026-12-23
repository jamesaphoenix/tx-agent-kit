# Operation policy

The application operation catalogue owns access, effects and exposure. Humans, agents, API keys and OAuth use the same current user rights. Credential grants narrow those rights. Transport adapters do not supply authority through a client name or header.

Every contract declares `access` and `effects`; neither has a default. Access is `public`, `user`, `member`, `admin`, `owner` or `systemAdmin`. Use the named effects in `platform/contract.ts` (`READ`, `WRITE`, `WRITE_IDEMPOTENT`, `DELETE`, `BILLABLE`, `BILLABLE_IDEMPOTENT`). Domain checks still enforce resource state, credit budgets, approvals and reconciliation.

Operations are exposed by default. Exclude a surface with a reason, for example `surfaces: { sdk: "Internal CLI transport only" }`. Supported surfaces are `api`, `sdk`, `cli`, `mcp`. Excluding API also excludes dependent remote clients. Excluding SDK leaves CLI available through its full typed transport. The web's typed `AppApi` client (`makeAppClient` from `@tx-agent-kit/application/api`) remains available for internal transport. These exposure choices do not identify HTTP clients: anyone with an authorised credential can make a manual request to an exposed API route.

Protocol routes are classified in `packages/application/src/platform/protocols.ts` (exported as `protocolRoutes` from `@tx-agent-kit/application`). Authentication exchanges, signed webhooks, health probes, identity/capability bootstrap and token-only unsubscribe retain their own authentication. They do not become business SDK/MCP commands.

## Grants and delegation

API keys and OAuth accept the same grants:

- `op:<operationId>` permits that operation.
- `api:read` is a live preset for non-mutating, non-billable operations.
- `api:write` is a live preset for mutations and billable operations, including paid reads.

Presets include future eligible operations. Combine both for read and write. A new key with an unknown grant is refused.

Every invocation authenticates the original credential again and checks current membership, role, organisation, workspace and enabled module. Organisation keys remain bound to their organisation and cannot invoke global private operations. A user or agent can manage keys when both their role and credential grant allow it. Child keys use the same user identity and organisation. They cannot exceed the parent's symbolic grants: a finite list of today's operations cannot delegate a live preset with future authority. Revoking a role or credential applies to later invocations even after discovery.

## Request limits

| Requests | Allowed |
| --- | --- |
| Signing in or up, and changing a password or an email address | 3 in 10 seconds for each IP address |
| Asking for a password reset | 3 in a minute for each IP address |
| All requests except `GET` together | 1,000 a minute for each IP address |
| All requests with an API key, where an MCP tool call makes two | 1,000 a minute for each key |

A request over a limit gets a 429. Better Auth keeps the first two, and a few more for OAuth and device login. On a developer's machine these are off, because the CLI signs in for every command. Change one under `rateLimit` in `packages/application/src/platform/auth.ts`: `customRules: { "/sign-in/email": { window: 60, max: 10 } }` allows ten sign-ins a minute. The last two are `RATE_LIMITER` and `API_KEY_RATE_LIMITER` in `packages/runtime/src/env.ts`. Every API process counts for itself. Behind a proxy the API finds a visitor's IP address with [`TRUST_PROXY`](DEPLOYMENT.md#proxies-in-front-of-the-api).

`apps/api/src/middleware/request-check.ts` refuses a request over 1 MB with a 413, and one with a null character, half of an emoji or JSON over 100 levels deep with a 400. Let the browser send files to the file storage itself.

## Discovery and generation

Authenticated `GET /api/capabilities?tenantId=...&workspaceId=...` returns permitted business operation metadata. Missing context produces `requires_context`; denied, disabled and API-excluded operations are omitted. Invalid supplied context fails rather than appearing empty. Organisation keys default to their bound organisation. `allowed` describes authorisation, not resource existence, funds or business success.

`pnpm --silent cli api list` uses current credentials and selected context. `api schema <id>` checks availability before describing contracts; command execution and `api call <id>` share the CLI exclusion gate. Static `--help` is an offline interface reference and does not claim current authorisation. Remote profiles are explicit.

MCP (`apps/mcp`) derives tool metadata directly from `AppApi` via `deriveMcpTools` and accepts optional `tenantId` and `workspaceId` URL query selectors. `tools/list` and `tools/call` use live capabilities and declared annotations. Calls reject arguments that conflict with the selected endpoint context. Actual operation input is authorised again by the API, so stale discovery cannot grant access. The API serves MCP at `/mcp`. An agent that starts its MCP server itself runs `pnpm --silent start:mcp` with `API_URL`, an API key in `MCP_AUTH_TOKEN` and, to hold every call to one place, `MCP_TENANT_ID` and `MCP_WORKSPACE_ID`.

Run `pnpm exec tsx scripts/generate-agent-instructions.ts` after changing operations. It regenerates the human/agent references under `docs/generated` and `.agents/skills`. `pnpm agents:check` checks reference drift in CI. Oxlint checks declarations and exclusion reasons, while `pnpm lint:project` verifies unique IDs/commands/routes and effect invariants.
