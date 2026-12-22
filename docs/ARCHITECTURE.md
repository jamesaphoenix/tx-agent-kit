# Architecture

`tx-agent-kit` runs on pure **Node.js 24**, **Effect 4.2.1**, **Postgres** (`drizzle-orm/node-postgres`), optional **Temporal** workers, and **Effect UI** (`shadcn-effect`). All application data lives in Postgres with explicit control-plane and tenant-shard placement plus explicit `tenantId` predicates.

Import direction is `apps/*` -> `packages/application` -> `packages/domains` -> `packages/runtime`: apps import application programs, which compose domain services. Public sibling services may depend on each other when their dependency graph is acyclic. Dependencies point inward and never back up: apps reach domains only through `@tx-agent-kit/application`, domains never import application, and nothing in `packages/` imports an app. Domain tables are the source for contracts; the `EdgeApi` definition and operation catalog are the source for transport surfaces.

```text
packages/domains/<name>  schema.ts, schema.internal.ts, browser-safe api.ts, Effect service.ts + Live Layer, testing.ts
packages/application     Layer composition, cross-domain workflows, typed operations, EdgeApi + makeEdgeClient (/api)
packages/query           Browser-safe defineListQuery (root) + Drizzle-enforced defineTableListQuery / runListQuery (/drizzle)
packages/config          Shared project metadata, public page metadata, and canonical URLs
packages/db              Table-only Postgres control/tenant registries and migrations (no owned tables or services)
packages/runtime         openNodeAppEnv, typed Postgres clients/context, common errors (/errors, /json, /url), telemetry
packages/local-runtime   Effect-native local dev supervisor, worktree state, Postgres schema isolation, seeding, doctor
packages/testing         Drizzle-derived makeTableFactory row builders and isolated Postgres schema harness
packages/tooling/lint    Oxlint custom rules, project invariant checker, and pnpm factories:sync
packages/tooling/http-vcr Explicit record/replay HTTP fixture harness with origin allowlist
apps/api                 Node.js Effect HttpApi server (startApiServer, port 4000), auth, webhooks, /health, static SPA
apps/worker              Node.js outbox/maintenance runner and optional Temporal rendering/agent-runtime worker
apps/cli                 Pure effect/cli command tree, direct Postgres local runner, Effect HttpClient remote transport
apps/mcp                 Node.js stdio and HTTP MCP server derived from EdgeApi
apps/web                 Pure effect/ui + shadcn-effect + Tailwind + Vite + @effect/ui-devtools
```

The folder layout inside `packages/application` and each app, and where new code goes, is in [AGENTS.md](../AGENTS.md#app-structure).

Domains expose five clean boundaries:
- Package root (`.`): public Effect services and domain types.
- `/api`: browser-safe Effect schemas, `defineListQuery` definitions, and HTTP errors. Never imports `schema.internal`, services, DB drivers, or Node builtins.
- `/schema`: public Drizzle Postgres table definitions used by `/api` schema derivation and database tooling.
- `/schema.internal`: server-only internal Drizzle tables (auth sessions/verifications/API keys, tenancy placements, webhook receipts, outbox events/deliveries, credit reversals/budget fundings/metered actions, email enrollments) that must never enter browser bundles.
- `/testing`: `makeTableFactory` row builders and `testFactories` map, blocked from production code by lint.

Services capture typed database/provider dependencies during construction in `make` and expose Effect methods with typed failures (`DomainError`). `service.ts` owns the service and its open-dependency `Live` Layer; substantial capabilities use a companion file such as `campaigns.ts`, `metering.ts`, or `payments.ts`. Pure rules remain ordinary functions. Application composition supplies infrastructure before dependent services are constructed, then creates fresh invocation-local actor/tenant scopes (`inTenant`, `withTenantLayer`, `inControl`, `provideScoped`). Apps run Effects only at HTTP, Worker, CLI, or vendor callback boundaries.

`packages/application/src/operations.ts` is a catalog of focused registrations. `op()` checks handler input/output types and validates dynamic transport inputs/results. `packages/application/src/api.ts` (exported as `@tx-agent-kit/application/api`) declares the browser-safe `EdgeApi` (`effect/http-api`), `makeEdgeClient` typed client, and `deriveMcpTools` metadata. Better Auth remains the vendor auth implementation; `AuthService` authenticates application calls, while `AuthGuards` composes cross-domain deletion/member rules. Drizzle Postgres pools are opened through `openNodeAppEnv` / `openDatabaseBindings` and supplied through typed `ControlDatabase` / `Database` Context services. Database registries import only `/schema` and `/schema.internal` exports.

The Oxlint setup in `.oxlintrc.json` and `packages/tooling/lint` rejects server imports in the browser, `schema.internal` leaks into `/api` or `apps/web`, private/relative domain imports, workspace escapes, raw DB queries outside domains, invalid table ownership, `throw` statements, async orchestration, direct Effect execution, raw `node:fs`/`child_process` outside platform boundaries, raw SQL outside domains, hand-written decoders, and every type assertion, non-null assertion and explicit `any`, tests included. Written type predicates, `!` on declarations, overloads and `declare` are rejected as well, and type-aware rules reject a hidden `any` in production code. `unknown` is restricted to reviewed user/API input declarations decoded with Effect Schema; internal types and tests use concrete contracts. The project checker (`pnpm lint:project`) verifies declared table ownership, non-null `tenantId` columns, 100% test factory parity, acyclic workspace dependencies, zero hardcoded secrets, zero internal table leaks, and no comment or nested configuration that switches a check off. See [Effect composition and testing](EFFECT.md).

The domain scaffold (`pnpm scaffold:domain`) derives Effect schemas through `drizzle-orm/effect-schema`, adds a domain-owned Effect service, `/api` contracts and `@tx-agent-kit/query` definitions, `makeTableFactory` builders, focused application registrations with organization or workspace scope, `EdgeApi` endpoints, MCP metadata, and co-located Node integration tests. Better Auth's CLI owns auth and organization table definitions (`pnpm auth:schema`). There are no hand-maintained duplicate row contracts.

## Authentication and permissions

Better Auth owns email/password, automatic signup sessions, password recovery, account sessions, organizations, teams, invitations, scoped API keys, device authorization and OAuth/PKCE. New passwords use its hasher; legacy PBKDF2 hashes remain readable. Email verification is not a signup gate. Google is optional configuration.

Every non-public operation authenticates a current session/key/token inside `packages/application`. A caller-supplied user id never establishes identity. Organization membership, current admin/owner permissions, credential scope and workspace assignment are enforced before business queries. Scoped keys name allowed operation IDs, are tied to one organization, and cannot manage keys. OAuth validates active tokens, audiences and read/write scopes. Better Auth organization calls receive a short-lived delegated session only after the original credential passes these checks; it is revoked immediately afterward.

Owner transfer promotes the new owner before demoting the old owner in one atomic Postgres transaction. Hooks and SQL triggers protect owners and the last administrator. API clients cannot bypass management rules through the vendor organization/key endpoints.

## Data placement

The control database holds auth, organizations/workspaces/membership, tenant placement, billing receipts/subscriptions/recharge settings and global product feedback. Tenant database shards own credits, private features, audit/notifications, outbox/email/campaigns, native jobs and optional automations.

```mermaid
flowchart LR
  CLI[Local CLI] --> App[Shared application]
  Web[Web / remote CLI / MCP] --> API[Node HTTP API]
  API --> App
  Jobs[Node / Temporal Worker] --> App
  App --> Control[Postgres control_db: membership + placement]
  Control --> Shard[Postgres shard_0 / shard_1]
```

Placement is persisted, not recomputed by modulo hashing. Adding a shard does not move existing tenants. Unknown, moving, disabled and unbound placements fail closed. Tenant queries include explicit `tenantId` predicates; this starter does not rely on RLS. Workspace queries also restrict organization and assigned workspace. Global product feedback deliberately lives outside tenant data: anyone can read, signed-in users can create/vote/comment, and configured product administrators can moderate. Private organization features remain separate.

## Credits and billing

Credits are safe integer units. Reserve/settle/release and idempotent grants run in serializable Postgres transactions. Postgres triggers enforce nonnegative balances, frozen accounts, monthly caps and immutable ledger/usage. Changed arguments for a reused reference fail; concurrent finalization only succeeds once. Financial records are never pruned.

Stripe checkout/portal use configured prices and a capability response disables unavailable actions. Signed webhook receipts are deduplicated; subscription state is timestamp-monotonic. Paid credit grants use payment-intent references. Partial refunds reverse cumulative entitlement once, preserve financial history and freeze accounts when spent credits create refund debt. Dispute terminal states survive late events.

Recharge has configured packs, saved payment methods, a monthly limit, atomic claims, Stripe idempotency keys, pending-intent reconciliation and 3DS browser confirmation. Failed or ambiguous charges remain paused for operator reconciliation. Local payment effects require explicit opt-in (`LOCAL_EXTERNAL_EFFECTS=true`). Automated tests use synthetic Stripe events against real local Postgres databases.

## Durable jobs and email

`apps/worker` runs the Node outbox processor, bounded maintenance sweeps (releasing expired credit holds, advancing due campaigns, draining pending emails, pruning transient published events), and optional Temporal rendering/agent-runtime workers. Local `pnpm cli jobs drain` executes the exact same `@tx-agent-kit/application` event handlers directly against Postgres without a background server. Email uses Resend only when configured; default local sends become previews.

Campaign and automation modules are off by default. Matching event campaigns enroll recipients idempotently, also supporting explicit enrollment/cancellation. Automation is a bounded notification schedule with pause and run history. The optional admin module exposes organization inspection, not a general database console.

## Web and local composition

`apps/web` is built directly with `effect/ui`, `effect/ui/html`, `effect/ui/kit`, `shadcn-effect` primitives (`apps/web/src/components/ui`), and Tailwind CSS. There is no React, Next.js, Orval, MSW, or `ra-core` dependency. The `@/*` alias lives under `apps/web`.

`apps/web` communicates with `apps/api` through `EdgeClient` (backed by `makeEdgeClient` from `@tx-agent-kit/application/api`) and `AuthClient` (Better Auth client), wrapped in reactive Effect UI queries and commands under `apps/web/src/queries/`. During local development (`pnpm dev`), Vite proxies `/api` and `/mcp` to Node `apps/api` (port 4000+) and mounts `@effect/ui-devtools` for live UI inspection over MCP (port 4774+). In production, `apps/api` serves the built `apps/web/dist` bundle directly alongside the API.

Local resource ownership follows [worktree isolation](WORKTREES.md): Postgres shares one repository-owned Docker container while per-worktree schemas (`wt_<id>`) and restricted roles isolate checkouts. `@tx-agent-kit/local-runtime` coordinates `pnpm dev`, `pnpm infra:ensure`, `pnpm dev:seed`, and `apps/cli`. CLI defaults to calling `openNodeAppEnv` directly against the worktree's Postgres schemas; an active development runtime switches it to the running API endpoint via `effect/http` (`HttpClient`).

## Versions and pinned toolchain

Effect is pinned to 4.2.1 (`effect`, `@effect/platform-node`, `@effect/vitest`, `@effect/ui-devtools`, `@effect/language-service`). Drizzle ORM and Kit are pinned together to `1.0.0-rc.4` (`drizzle-orm/effect-schema` and `drizzle-orm/node-postgres`; do not import `drizzle-orm/effect-postgres`). HTTP API imports use `effect/http-api`; CLI uses `effect/cli`; web UI uses `effect/ui`. Better Auth dependencies share the pinned `@better-auth/utils` version.

## Optional native workloads

[Guided setup](SETUP.md) records Temporal and observability choices for humans and agents. [Temporal execution](TEMPORAL.md) is optional and uses an externally provisioned service. Rendering and custom agent activities live in `apps/worker`; API authentication, permissions and application data remain in `apps/api` and `packages/application`. Postgres dispatch uses a dedicated direct `LISTEN` session.

See [CRUD.md](CRUD.md), [METERED-JOBS.md](METERED-JOBS.md), [OBSERVABILITY.md](OBSERVABILITY.md), [OPERATION-POLICY.md](OPERATION-POLICY.md), and [HARNESS.md](HARNESS.md) for detailed policies and diagnostics.
