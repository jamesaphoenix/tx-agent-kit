# tx-agent-kit

Agent-first TypeScript SaaS starter built on **Node.js 24**, **Effect 4.2.1**, **Postgres** (`drizzle-orm@1.0.0-rc.4`), **Temporal**, **Effect UI** (`shadcn-effect`), and a **CLI-driven** worktree-isolated workflow.

## Stack

- `apps/api`: Pure Node.js Effect `HttpApi` server (`startApiServer`, default port `4000`) serving `EdgeApi`, Better Auth, webhooks, `/health`, and built `apps/web/dist` static assets.
- `apps/worker`: Pure Node.js outbox/maintenance runner and optional Temporal rendering/agent-runtime worker.
- `apps/mcp`: Authenticated MCP stdio and HTTP servers derived directly from `EdgeApi`.
- `apps/web`: Pure `effect/ui` + `shadcn-effect` + Tailwind CSS + Vite + `@effect/ui-devtools` MCP (zero React, zero Next.js).
- `apps/cli`: Pure `effect/cli` + `@tx-agent-kit/local-runtime` + `effect/http` CLI executing directly against worktree Postgres (zero HTTP hop) or attaching to `pnpm dev` / explicit remote profiles.
- `packages/domains/*`: Domain-owned Postgres Drizzle schemas (`/schema`, `/schema.internal`), browser-safe `/api` contracts, Effect 4 services, and `makeTableFactory` `/testing` factories.
- `packages/application`: Cross-domain workflows, `EdgeApi`, `makeEdgeClient`, `deriveMcpTools`, and typed operation catalog.
- `packages/runtime`: Pure Node `openNodeAppEnv`, `Database` / `ControlDatabase` Context services, typed errors, JSON/URL helpers, and OpenTelemetry primitives.
- `packages/local-runtime`: Effect 4 worktree state, process supervisor, shared Docker Postgres schema isolation, local seeding, and read-only doctor.
- `packages/db`, `packages/query`, `packages/testing`, `packages/config`, `packages/tooling/*`: Migrations registry, cursor pagination (`defineTableListQuery`), `makeTableFactory` + isolated Postgres schema harness, Oxlint + project invariant checker, and HTTP VCR.

## Prerequisites

| Tool | Version |
| --- | --- |
| Node.js | 24+ |
| pnpm | 10.28+ (`corepack enable`) |
| Docker | 24+ (for local shared Postgres and integration containers) |
| 1Password CLI (`op`) | Optional, for staging/prod secret injection |

## Quickstart

```sh
pnpm install --frozen-lockfile
pnpm infra:ensure
pnpm dev
```

Local endpoints (worktree-isolated ports, defaults shown):
- Web: `http://localhost:3310`
- API: `http://127.0.0.1:4000`
- DevTools MCP: `http://127.0.0.1:4774/mcp`

## CLI-Driven Workflow

```sh
pnpm cli dev status --json       # strictly read-only status (ports, schema, DevTools MCP)
pnpm cli dev doctor              # read-only worktree + Postgres diagnostics
pnpm cli dev seed --all          # seed owner, admin, member personas
pnpm cli ops list                # live authorised operations
pnpm cli org list                # direct local Postgres execution (zero HTTP hop)
pnpm cli jobs drain              # drain pending Postgres domain_events directly
pnpm cli dev reset --yes         # reset isolated worktree Postgres schemas
```

## Common Commands

```sh
pnpm dev                 # supervise Node API + Worker + Vite Web + DevTools MCP
pnpm build               # build apps/web production bundle
pnpm start:api           # run production Node API server
pnpm start:worker        # run production Node worker
pnpm start:mcp           # run Node MCP server
pnpm type-check          # strict TypeScript check (exactOptionalPropertyTypes, verbatimModuleSyntax)
pnpm lint                # oxlint + project invariants + @effect/language-service diagnostics
pnpm test                # unit, lint, and Effect UI (web) test suites
pnpm test:frontend       # Effect UI Story/Play tests (no server or DB required)
pnpm test:integration    # pure Node real-Postgres isolated-schema integration suite
pnpm test:worker         # worker / Temporal native test suite
pnpm verify:fast         # affected-package fast verification
pnpm verify:pr           # parallel affected PR verification
pnpm db:generate         # generate Postgres migrations via drizzle-kit
pnpm db:migrate:local    # apply Postgres migrations to current worktree schemas
pnpm factories:sync      # verify/sync test factory coverage across all tables
pnpm agents:check        # verify docs/generated/agent-operations.{md,json}
pnpm phoenix:up          # optional local Arize Phoenix UI + OTLP HTTP (:6006)
pnpm phoenix:stop        # stop local Arize Phoenix container
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Effect 4 Conventions](docs/EFFECT.md)
- [Database (Postgres)](docs/DATABASE.md)
- [CLI & Local Development](docs/CLI.md)
- [Worktree Isolation](docs/WORKTREES.md)
- [Setup](docs/SETUP.md)
- [Deployment & Docker](docs/DEPLOYMENT.md)
- [Temporal Workers](docs/TEMPORAL.md)
- [Observability](docs/OBSERVABILITY.md)
- [SaaS UI Guidelines](docs/SAAS-UI.md)
- [CRUD & List Queries](docs/CRUD.md)
- [Metered Jobs](docs/METERED-JOBS.md)
- [Operation Policy](docs/OPERATION-POLICY.md)
- [Harness & Verification](docs/HARNESS.md)

