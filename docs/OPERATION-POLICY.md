# Operation policy

The application operation catalogue owns access, effects and exposure. Humans, agents, API keys and OAuth use the same current user rights. Credential grants narrow those rights. Transport adapters do not supply authority through a client name or header.

Every operation declares `effects: { readOnly, billable, destructive, idempotent }`. Access is `public`, `user`, `member`, `admin`, `owner` or `systemAdmin`. Existing `public`/`admin` options remain shorthand; tenant paths default to member access. Owner-only organisation deletion/transfer and product administration declare their actual access. Domain checks still enforce resource state, credit budgets, approvals and reconciliation.

Operations are exposed by default. Exclude a surface with a reason, for example `surfaces: { sdk: "Internal CLI transport only" }`. Supported surfaces are `api`, `sdk`, `cli`, `mcp`. Excluding API also excludes dependent remote clients. Excluding SDK leaves CLI available through its full typed transport. The web's typed `EdgeApi` client (`makeEdgeClient` from `@tx-agent-kit/application/api`) remains available for internal transport. These exposure choices do not identify HTTP clients: anyone with an authorised credential can make a manual request to an exposed API route.

Protocol routes are classified in `packages/application/src/protocols.ts` (exported as `protocolRoutes` from `@tx-agent-kit/application`). Authentication exchanges, signed webhooks, native bridge calls, health probes, identity/capability bootstrap and token-only unsubscribe retain their own authentication. They do not become business SDK/MCP commands.

## Grants and delegation

API keys and OAuth accept the same grants:

- `op:<operationId>` permits that operation.
- `api:read` is a live preset for non-mutating, non-billable operations.
- `api:write` is a live preset for mutations and billable operations, including paid reads.

Presets include future eligible operations. Combine both for read and write. Bare operation IDs on old API keys remain accepted; newly created keys store canonical `op:` grants. Unknown grants fail closed. Existing OAuth read/write scopes retain their names.

Every invocation authenticates the original credential again and checks current membership, role, organisation, workspace and enabled module. Organisation keys remain bound to their organisation and cannot invoke global private operations. A user or agent can manage keys when both their role and credential grant allow it. Child keys use the same user identity and organisation. They cannot exceed the parent's symbolic grants: a finite list of today's operations cannot delegate a live preset with future authority. Revoking a role or credential applies to later invocations even after discovery.

## Discovery and generation

Authenticated `GET /api/capabilities?tenantId=...&workspaceId=...` returns permitted business operation metadata. Missing context produces `requires_context`; denied, disabled and API-excluded operations are omitted. Invalid supplied context fails rather than appearing empty. Organisation keys default to their bound organisation. `allowed` describes authorisation, not resource existence, funds or business success.

`pnpm --silent cli api list` uses current credentials and selected context. `api schema <id>` checks availability before describing contracts; command execution and `api call <id>` share the CLI exclusion gate. Static `--help` is an offline interface reference and does not claim current authorisation. Remote profiles are explicit.

MCP (`apps/mcp`) derives tool metadata directly from `EdgeApi` via `deriveMcpTools` and accepts optional `tenantId` and `workspaceId` URL query selectors. `tools/list` and `tools/call` use live capabilities and declared annotations. Calls reject arguments that conflict with the selected endpoint context. Actual operation input is authorised again by the API, so stale discovery cannot grant access.

Run `pnpm exec tsx scripts/generate-agent-instructions.ts` after changing operations. It regenerates the human/agent references under `docs/generated`, `.agents/skills` and `.claude/skills`. `pnpm agents:check` checks reference drift in CI. Oxlint checks declarations and exclusion reasons, while `pnpm lint:project` verifies unique IDs/commands/routes and effect invariants.
