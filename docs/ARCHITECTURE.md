# Architecture

How the system fits together. It runs on Node.js 24 and Postgres, with no Cloudflare runtime. The folder layout and the coding rules are in [AGENTS.md](../AGENTS.md#app-structure).

```mermaid
flowchart LR
  CLI[Local CLI] --> App[packages/application]
  Web[Web / remote CLI / MCP] --> API[Node HTTP API]
  API --> App
  Jobs[Node worker] --> App
  App --> Domains[packages/domains]
  Domains --> Control[Control database]
  Domains --> Shard[Tenant database shard]
```

## Packages

```text
packages/domains/<name>   tables, business rules, typed errors, Effect services; imported as @domains/<name>
packages/application      operations, access checks, cross-domain workflows, API definition
packages/query            what an API record, a list query and a page look like, for server and browser
packages/config           project metadata and canonical URLs
packages/db               table registries and migrations, no tables or services of its own
packages/runtime          Node app environment, database clients, list queries, common errors, telemetry
packages/local-runtime    local dev runtime, worktree state, seeding, doctor
packages/testing          the builder behind every domain's row factories
packages/tooling          lint rules and recorded HTTP fixtures
apps/api                  Node HTTP server: API, authentication routes, webhooks, MCP, built web files
apps/worker               one background process: events, emails, sweeps and optional Temporal jobs
apps/cli                  local and remote command line
apps/mcp                  MCP tools, served by the API at /mcp and as a command over stdio
apps/web                  effect/ui web app
```

## One declaration per operation

An operation is declared once, in `packages/application/src/features/<name>/contract.ts`: its path, command, input, output, access and effects. `operations.ts` beside it attaches the server code with `implement()`, which types the handler from the contract and validates outside input and every result. A field the contract does not have is refused over HTTP, in the CLI and in MCP tools alike.

The HTTP API (`AppApi`), the web client (`makeAppClient`), the CLI commands and the MCP tools all derive from the contracts. The records they return take every column's type from the domain's Drizzle tables. See [records](CRUD.md#records). [Operation policy](OPERATION-POLICY.md) covers who may call what, and from where.

## Authentication and permissions

Better Auth owns sign-up, sessions, password recovery, organizations, teams, invitations, API keys, device login and OAuth. Email verification does not block sign-up. Google is optional.

- `packages/application` checks the session, key or token on every non-public operation. A user ID sent by the caller never proves who they are.
- Organization membership, current role, credential scope and workspace assignment are checked before any business query.
- An API key names the operations it allows, belongs to one organization, and cannot pass on more than it has.
- Better Auth organization calls receive a short-lived session after those checks pass, and it is revoked straight afterwards. The vendor's own organization and key endpoints cannot be used to skip our rules.
- Hooks and SQL triggers protect owners and the last administrator. Ownership transfer promotes the new owner before demoting the old one, in one transaction.

## Data placement

| Database | Holds |
| --- | --- |
| Control | Auth, organizations, workspaces, membership, tenant placement, billing receipts, subscriptions, recharge settings, public product feedback |
| Tenant shards | Credits, private features, audit, notifications, outbox, email, campaigns, native jobs, automations |

- Placement is stored, not computed from a hash, so adding a shard moves nobody. Unknown, moving and disabled placements fail closed.
- Tenant queries filter on `tenantId` explicitly. If one forgets, [row-level security](DATABASE.md#row-level-security) still hides the rows of other organizations and refuses to write them.
- Public product feedback sits outside tenant data on purpose: anyone can read it, signed-in users can post, and product administrators moderate.
- Moving a tenant between shards is not automated. It needs a maintenance window, drained jobs and a financial reconciliation.

See [database setup](DATABASE.md).

## Credits and billing

- Credits are whole numbers. Reserve, settle, release and grant run in serializable transactions, and each reference can only be used once with the same arguments.
- Database triggers enforce non-negative balances, frozen accounts, monthly caps and an immutable ledger. Financial records are never pruned.
- Stripe webhooks are signed and deduplicated, and an older event never overwrites a newer subscription state.
- An organization has one subscription. Checkout refuses a second one while the first is running.
- Billing notices, and campaigns started by a billing event, go to every owner and administrator and to nobody else.
- Deleting an organization first turns off its automatic recharge, automations and campaigns. When deletion stops halfway, the organization is still there and its owner can delete it again.
- A partial refund reverses the matching credits once. An account that already spent them is frozen until new purchases have paid for them. A disputed payment freezes the account too, and stops further purchases. Refunds and disputes on other payments, such as a subscription, leave credits alone.
- Automatic recharge has a monthly limit and supports 3DS confirmation. Each payment is saved before it is charged. When the answer gets lost, the next sweep asks Stripe about that same payment and never starts a second one. It charges the customer's default payment method, or else the last one Checkout saved. When there is none, or the charge is declined, automatic recharge stops until someone saves its settings again.

Automated tests use synthetic Stripe events. Check live checkout, refunds, disputes and 3DS on staging. [Metered jobs](METERED-JOBS.md) covers budgets for jobs whose cost is not known up front.

## Jobs and email

- Domain events are written to an outbox in the same transaction as the data. `apps/worker` delivers them, and tries a failed one again for five days. A handler can see an event twice, so it must be safe to repeat. `pnpm cli jobs drain` does the same once, without the worker.
- Maintenance sends email, then advances campaigns, releases expired credit holds, ends native jobs that are past their deadline and prunes only published events and completed sends. Each step stands alone: one that keeps failing does not stop the others, and is reported to Sentry.
- Email goes through Resend when it is configured, and becomes a local preview when it is not. Resend's duplicate protection lasts 24 hours, so an email still unsent after 23 hours is marked `expired`, never sent, and reported to Sentry. Unsubscribing stops campaign email.
- [Lifecycle emails](LIFECYCLE-EMAILS.md) are on by default. Tenant campaigns and automations are off by default.
- Temporal is optional, for rendering and agent jobs. The Temporal service itself is set up elsewhere. See [Temporal workers](TEMPORAL.md).

## Web

`apps/web` talks to the API through `AppClient` and Better Auth's client, wrapped in reactive queries. In production `apps/api` serves the built web app; in development Vite passes API calls through to it. Public pages carry canonical and social metadata, and signed-in pages are `noindex`. Blog content and legal copy are examples to replace. The [UI reference](SAAS-UI.md) covers layout and components.

## Local development

The CLI imports the application directly and runs against the worktree's database, with no server. While `pnpm dev` is running, the CLI calls its API instead. Each [worktree](WORKTREES.md) keeps its own data in separate schemas on one shared Postgres server.

## Versions

- Effect packages are pinned to 4.2.1. Drizzle ORM and Kit are pinned together to `1.0.0-rc.4` for Effect 4 schema support. Better Auth packages share one `@better-auth/utils` version so plugin types agree. After upgrading them, run `pnpm auth:schema` to write the auth and organization tables of the new version, and then `pnpm db:generate`.
- Upgrade each group together, then regenerate schemas and run the integration tests.
