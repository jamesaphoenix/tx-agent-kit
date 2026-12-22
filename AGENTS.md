# tx-agent-kit

Node.js, Postgres, Temporal, and Effect 4.2.1 SaaS starter with Effect UI (`shadcn-effect`) and a CLI-driven application architecture. No em dashes in project content.

## Architecture and Effect 4.2.1 rules

- Read `docs/ARCHITECTURE.md` and `docs/EFFECT.md` before changing architecture.
- Pure Node.js + Postgres runtime (no Cloudflare Workers, Wrangler, Miniflare, D1, or Hyperdrive). Postgres owns all application data (control plane + tenant shards).
- Before adding a helper, search existing exports and nearby code; use native JavaScript for generic work, put browser-safe runtime primitives in `@tx-agent-kit/runtime/{errors,json,url}` or `@tx-agent-kit/config`, keep domain rules in their owning package, and consolidate only functions with matching behaviour and errors.
- Domains live in `packages/domains/<name>`:
  - Package root exports public Effect services and domain types.
  - `/api` exports browser-safe Effect schemas, `defineListQuery` definitions, and HTTP error unions (never `schema.internal`, services, DB drivers, or Node builtins).
  - `/schema` exports public Drizzle Postgres tables for database tooling and `/api` derivation.
  - `/schema.internal` exports server-only internal Drizzle tables (secrets, claim tokens, webhooks, outbox, placement, reversals) that must never leak into `/api` or `apps/web`.
  - `/testing` exports `makeTableFactory` row builders and `testFactories` for every table owned by the domain.
- Imports flow one way: `packages/domains/*` -> `packages/application` -> `apps/*`. App source reaches domains only through `@tx-agent-kit/application` (`/api` in the browser); if something is missing there, add a use case or re-export. Domains never import application or apps, and application never imports apps. `agent-kit/import-boundaries` enforces it.
- No type assertions (`as T`, `as any`, `as unknown as T`, `<T>x`), non-null assertions (`!`) or explicit `any`, including tests; `as const` is fine. Prove the type instead: decode with a schema, narrow with a check, or fix the declaration it came from.
- The quieter ways to invent a type are rejected too: written type predicates (`value is T`), `!` on declarations, function overloads, `declare`, Effect's `cast` and `hole`, the `Function` type, method-style signatures (`save(note): void`), and values that reach production code as a hidden `any` (`response.json()`, `Reflect.get`). Let TypeScript infer a guard, or narrow with `isReadonlyArray` / `isJsonObject`.
- Never switch a check off: no `@ts-ignore`, `@ts-nocheck`, lint-disable comments or nested lint configuration. A test may use `@ts-expect-error` with a reason.
- The lint rules, TypeScript configs and `.github/` belong to the owner in `.github/CODEOWNERS`. Do not loosen them to pass a check, and never merge a change to them by bypassing review without the owner's explicit approval.
- Never write decoders by hand. External and persisted data (request bodies, JSON files, provider responses, environment JSON) goes through an Effect Schema, never `JSON.parse` plus field checks, a hand-written type guard, or `response.json<T>()`.
- Database access is Drizzle only, through the owning domain's tables and service. No raw SQL outside `packages/domains`.
- The `legacy` lists in `.oxlintrc.json` name the files that predate these rules. They may only shrink; `legacy-lists.test.ts` fails if one grows or a listed file is already clean.
- Import another domain's exported schema, `/api`, or service by package name. Never import its internals or cross workspace boundaries with relative paths.
- Domains own tables, contracts, typed errors and Effect services. Domain services may import public sibling services; the dependency graph must remain acyclic. `packages/application` composes services, coordinates cross-domain workflows, and exposes `EdgeApi` + `makeEdgeClient` + `deriveMcpTools` from `@tx-agent-kit/application/api`. Apps own transport and platform composition. Do not add ports, repositories or a Layer per use case without a concrete need.
- Use Effect 4 `Context.Service` with deterministic keys (`@tx-agent-kit/<pkg>/<module>/<Service>`) and explicit `Layer.effect` / `Layer.scoped` / `Layer.succeed` construction. Keep each service and its open-dependency `Live` Layer together in `service.ts`; split substantial implementations when useful. Capture dependencies during construction rather than leaking them into method requirements. Pure rules remain ordinary functions.
- Assemble domain Layers in `packages/application`. Apps supply configuration, database bindings and resource lifecycles via `openNodeAppEnv`. Keep authenticated actor and tenant scope invocation-local (`inTenant`, `withTenantLayer`, `inControl`, `provideScoped`). Never bake production dependencies into test Layers or override dependencies after a dependent service has captured them.
- `unknown` is permitted only on reviewed incoming user/API input declarations that immediately decode it with an Effect Schema. No internal `unknown` values, return types, collection elements, type aliases, `Schema.Unknown` or double casts through `unknown`, including tests. Use concrete domain types, inferred operation results, `JsonValue` / `JsonObject` for genuinely dynamic JSON, and generic result-preserving helpers. Register new input decoders in `packages/tooling/lint/rules/validated-input.mjs` with a regression.
- Expected business and infrastructure errors use typed Effect failures (`Schema.TaggedError` / `Data.TaggedError`, yieldable directly with `yield* error` without wrapping in `Effect.fail`). No `throw` statements, explicit `any` or Promise orchestration in Effect core implementations. Vendor callbacks and app/process boundaries may translate failures to the vendor's required rejected Promise or exception. Run Effects at those boundaries, not inside other Effects.
- Drizzle (`drizzle-orm@1.0.0-rc.4`) is authoritative: derive Effect schemas with `drizzle-orm/effect-schema`, and use `drizzle-orm/node-postgres` (do not import `drizzle-orm/effect-postgres`). `packages/db` aggregates table-only exports for Postgres migrations; never import services into the schema registry. Typed database clients are scoped via `ControlDatabase` / `Database` Layers.
- Use `@tx-agent-kit/query` (`defineListQuery` in browser-safe domain `/api`, `defineTableListQuery` + `runListQuery` from `@tx-agent-kit/query/drizzle` in server `service.ts`) for cursor-paginated, sorted, filtered list endpoints.
- Every registered table (including `schema.internal.ts` tables) requires a typed `@tx-agent-kit/testing` (`makeTableFactory`) builder and `testFactories` entry. Run `pnpm factories:sync` after schema changes. Keep testing imports out of production. CRUD operations declare complete resource metadata; custom operations remain explicit. Follow `docs/CRUD.md`.
- Metered native jobs allocate before paid work, preserve exact cost evidence, reserve approval increases before resuming, and hold ambiguous usage for audited reconciliation. Follow `docs/METERED-JOBS.md`.
- Feedback Growth Hub (in-app reports, 1-click signed email feedback, Stripe cancellation capture, ratings rankings, `/admin/feedback`, and `/v1/private/feedback/*` for the shared `feedback-hub` MCP) lives in `packages/domains/feedback`. Follow [docs/FEEDBACK.md](docs/FEEDBACK.md).
- Lifecycle emails (welcome, activation, thank-you, win-back) are defined only in `packages/domains/email/src/lifecycle.ts` and are on by default. Follow [docs/LIFECYCLE-EMAILS.md](docs/LIFECYCLE-EMAILS.md).
- Use `pnpm scaffold:domain` for repetitive domain setup. Keep business rules handwritten and small.
- Keep files modular and anti-slop (`agent-kit/max-file-lines`): normal modules cap at `800` code lines and composition roots/tests cap at `2,000` code lines (excluding blank lines, comments, and `*.generated.*`). Keep code SOLID, DRY, and KISS and always de-duplicate shared logic instead of copy-pasting; if an area has no established folder structure for a new capability yet, launch 2-3 subagents to propose competing modular architectures and implement the most SOLID, DRY, KISS option.

## App structure

This is the agreed layout. **The code is moving to it one feature at a time, starting with billing, so check what exists before you import.** Until a feature has moved, change it where it lives today (`apps/web/src/pages`, `apps/web/src/queries`, `apps/api/src/index.ts`, `packages/application/src/operations`). Move a whole feature in its own change, never half of one, and do not mix a move with a behaviour change.

Split by feature, not by operation. A feature has the same name in every layer.

### `packages/application/src`

```text
features/<name>/
  contract.ts                 browser-safe: path, command, input, output, access, effects
  operations.ts               check access, call the domain, return
workflows/                    work that spans several domains
platform/                     auth, context, permissions, Layers
```

- Business rules live in `packages/domains`, not here.
- A feature never imports another feature. Work that needs two of them goes in `workflows/`.
- Index files list features and contain no logic.
- Declare an operation once, in its contract. The API, CLI, MCP tools and web client derive from it.

### `apps/web/src`

```text
main.ts                       starts the app
app/                          everything around the pages
  app.ts                      signed in or out, and which view to show
  workbench.ts                signed-in area, organization switching
  shell.ts                    sidebar, header, page frame
  routes.ts   navigation.ts
  layers.ts                   joins every feature's queries
features/
  billing/
    billing-page.ts           layout only
    credits-page.ts
    components/               used by this feature only
    queries.ts                every API read and write for the feature
    testing.ts                fake API responses
    billing.play.test.ts
  auth/  onboarding/  dashboard/  organization/  account/  api-keys/
  feature-board/  feedback/  email/  campaigns/  automations/
  notifications/  native-jobs/  audit/  admin/  data-explorer/  marketing/
components/
  ui/                         design system: button, dialog, input, table
  shared/                     query-view, section-card, command-form, confirm-action
lib/                          API client, errors, analytics, Sentry
testing/                      shared test setup
```

- Imports go `app` -> `features` -> `components` and `lib`, never back.
- A feature may import another feature's `queries.ts`, but not its pages or components.
- A small feature is a page and `queries.ts`. Add `components/` when the page gets long.
- Used by one feature: keep it in that feature. Used by several: `components/shared`. Purely visual: `components/ui`.

### `apps/api/src`

```text
index.ts                      process entry: read configuration, start the server
server.ts                     Node HTTP server: body limits, shutdown
router.ts                     picks the handler for each request
api/                          normal operations
  handlers.ts                 connects contracts to operations
  authentication.ts           who is calling
  run-operation.ts            calls packages/application, maps errors
routes/                       only what is not a normal operation
  auth.ts                     Better Auth, and the paths we block
  oauth-metadata.ts           /.well-known/*
  stripe-webhook.ts
  native-bridge.ts            internal calls from native jobs
  private-feedback.ts         token-protected feedback API
  site.ts                     web files, redirects, 404s, noindex
  health.ts
middleware/
  rate-limit.ts   telemetry.ts
```

- There is no `features/` folder here on purpose. `apps/api` turns HTTP into a call to `packages/application`, so adding an operation should not add logic here.

### `apps/cli` and `apps/mcp`

- Both are thin: they turn a command or tool call into an operation and print the result. Build request paths with one shared function in `packages/application`, not one per app.
- Operation commands are generated from the contracts. Handwritten commands (`dev`, `auth`, `setup`, `context`) get a file each.

## Web UI and frontend testing

- `apps/web` is pure `effect/ui` + `shadcn-effect` + Tailwind CSS + Vite + `@effect/ui-devtools` MCP. Zero React, zero Next.js, zero Orval, zero MSW, zero Faker, zero `ra-core`. No Drizzle runtime or server/internal schema imports in `apps/web` (consume `@tx-agent-kit/application/api`, domain `/api`, and browser-safe runtime subpaths).
- Keep `shadcn-effect` primitives (`apps/web/src/components/ui`) and `@/*` aliases under `apps/web`. Keep colors and radii in semantic theme tokens, use Tailwind for layout, and follow [docs/SAAS-UI.md](docs/SAAS-UI.md) when designing or refining the SaaS workbench UI.
- Frontend tests (`pnpm test:frontend`) use `@effect/vitest`, `effect/ui/html/testing` (`HtmlPlay`, `HtmlScene`, `HtmlLocator`), `effect/ui/testing` (`Locator`, `Story`), and `makeWebTestEnv` in `apps/web/src/testing.ts` against happy-dom with deterministic typed service test Layers. Retain real API/database integration tests for permissions and persistence, plus a small browser journey suite (`pnpm test:browser`). Run `pnpm test:frontend` without a dev server or database.

## Platform, workers, telemetry and quality gates

- `apps/api` is a pure Node.js HTTP server (`startApiServer`, default port `4000`) serving `EdgeApi`, Better Auth, webhooks, `/health`, and built `apps/web/dist` static assets.
- `apps/worker` is a pure Node.js outbox/maintenance runner and optional Temporal rendering/agent-runtime worker (`apps/worker/src/index.ts`). The Temporal service is provisioned externally.
- `apps/mcp` exposes authenticated MCP stdio and HTTP servers derived directly from `EdgeApi`.
- Resolve tenant placement from the directory. Every tenant query includes `tenantId`. Missing placement fails closed.
- Use Postgres serializable transactions for atomic writes. Credit ledger and usage records are immutable audit trails and never pruned.
- Arize Phoenix (`docker-compose.phoenix.yml`, `pnpm phoenix:up`) is optional and local-only (UI + OTLP HTTP at `http://127.0.0.1:6006`). Optional production telemetry goes through an own-hardware Collector to GCP. Follow `docs/OBSERVABILITY.md`; preserve W3C context across durable events and keep metrics bounded.
- TDD. Run focused tests while iterating; lint and type-check at the final gate.
- Root `tsconfig.json` enables `strict`, `exactOptionalPropertyTypes`, and `verbatimModuleSyntax`, plus pinned `@effect/language-service` Effect v4 correctness and anti-pattern diagnostics. `pnpm lint` runs `pnpm lint:oxlint` (`--deny-warnings`), `pnpm lint:project`, and `pnpm lint:effect`.
- Lint lives in `packages/tooling/lint`: source rules run through Oxlint, project checks cover table ownership, tenant columns, factory coverage, package cycles, hardcoded secrets, and internal table leaks. Add co-located regressions there, not new root boundary scripts.
- CLI (`apps/cli`) uses pure `effect/cli` + `@tx-agent-kit/local-runtime` + `effect/http` (`HttpClient`). It defaults to direct local execution against the worktree's Postgres schemas via `openNodeAppEnv` (zero HTTP hop), isolates ignored state per Git worktree, uses real sessions, and requires explicit remote profiles.
- Tests are co-located: `*.test.ts` for focused rules/services, `*.integration.test.ts` for real Node + Postgres integration (`vitest.integration.config.ts`), `*.play.test.ts` / `*.story.test.ts` for Effect UI tests, and `*.native.test.ts` for worker/Temporal tests. No root `tests/` directory.
- Prefer real local Postgres instances (or isolated `test_*` schemas via `@tx-agent-kit/testing/postgres`) for migrations, constraints, tenant isolation, concurrency and financial invariants. Substitute external providers for ordinary tests. Test runtimes dispose cleanly on completion and interruption; no `pnpm dev` or provider credentials required for ordinary tests.
- `pnpm dev` runs via `@tx-agent-kit/local-runtime`, shares worktree state with CLI, allocates ports (API 4000+, Web 3310+, DevTools MCP 4774+), supervises Node `apps/api`, `apps/worker`, and Vite `apps/web`, and owns the runtime lock. Never tear down shared external infrastructure.
- Secret templates contain only `op://` references. No secrets or hardcoded personal account IDs in git.

## Execution setup

- Read `execution.config.json` and `observability.config.json` before platform work. If a required user choice is undecided, ask the user and wait for their answer. Presets are not decisions.
- Humans use `pnpm run setup` interactively. Agents use `pnpm --silent run setup --temporal yes|no --observability console|local|gcp|off --non-interactive --json` after receiving the user's choice. `pnpm run setup help` lists connection flags.
- Run `pnpm run setup doctor` for the read-only checklist. Keep secrets out of CLI flags and pass them through `op run`.
- Worker activities use shared public services with direct Postgres connections and fresh tenant placement scopes.

## Native execution choice

<!-- execution:decision:start -->
Temporal decision: undecided.
Worker types when enabled: rendering, agent-runtime. Temporal service is externally provisioned.
<!-- execution:decision:end -->

<!-- observability:decision:start -->
Observability decisions: none. Ask the user for each unset environment. GCP via an own-hardware Collector is recommended for staging/prod; off requires an explicit decision.
<!-- observability:decision:end -->

- Operation exposure and grants follow [docs/OPERATION-POLICY.md](docs/OPERATION-POLICY.md). Agent command references are generated in [docs/generated/agent-operations.md](docs/generated/agent-operations.md) via `pnpm exec tsx scripts/generate-agent-instructions.ts` and checked with `pnpm agents:check`; use live discovery before calling. Do not edit generated agent references.
- Use `pnpm worktree:create` and `pnpm worktree list|setup|verify|stop|remove` for lifecycle management. Preserve diagnostics and remove only clean merged worktrees. `pnpm check --json --label NAME -- COMMAND` retains diagnostic artifacts. External HTTP tests can use `@tx-agent-kit/http-vcr` with explicit record/replay and an origin allowlist.

## Local worktree resources

- Follow [docs/WORKTREES.md](docs/WORKTREES.md). Local Postgres uses one shared Docker Postgres server with separate per-worktree schemas (`wt_<id>`) and restricted roles; Temporal uses the configured shared namespace and prefixed rendering/agent-runtime queues.
- Use the versioned ignored worktree manifest (`state/worktree.json`) and shared connection resolver. Do not invent cache keys, ports, Temporal prefixes or direct Postgres URLs independently. Never copy state between checkouts.
- Worktree stop/remove must preserve shared infrastructure and other worktrees. Only explicit `pnpm infra:stop --yes` may stop repository-owned shared services after checking active runtimes and locks. Never manage the external Temporal service or shared external infrastructure.

## Agent debugging with Effect UI DevTools (MCP, WebMCP, OpenTUI)

- `apps/web` runs `DevToolsVite.plugin({ dispatch: true, port })` in dev (`apps/web/vite.config.ts`) and mounts `DevTools.layer({ position: "BottomRight", webMcp: { dispatch: true } })` in dev only (`apps/web/src/main.ts`, tree-shaken out of production builds).
- Agents can connect to the live DevTools MCP server (or browser WebMCP via `navigator.modelContext`) to read the Effect UI `MessageLog`, inspect live Component `Model` state, Commands, Subscriptions, and causal chains, and (when allowed) dispatch `Message`s directly into running components.
- Discover the worktree's live DevTools MCP URL with `pnpm --silent cli dev status --json` (read-only; reads `devtoolsMcpUrl`, default `http://127.0.0.1:4774/mcp`, port controlled by `EFFECT_UI_DEVTOOLS_PORT`).
- Terminal UI apps built with `@effect/ui-opentui` stream their logs into the exact same browser inspector and MCP server by providing `DevToolsHeadless.layer({ server })` from `@effect/ui-devtools/DevToolsHeadless` (or `terminalDevToolsLayer()` from `@tx-agent-kit/local-runtime/devtools`). When Vite is not running, start the standalone inspector server with `pnpm exec effect-ui-devtools`.
