# tx-agent-kit

Node.js, Postgres and Temporal SaaS starter on Effect 4.2.1. It has no Cloudflare runtime. `CLAUDE.md` links to this file. No em dashes in project content.

## Where to look

| Before you change | Read |
| --- | --- |
| How the system fits together | [ARCHITECTURE](docs/ARCHITECTURE.md) |
| Services, Layers, errors, test placement | [EFFECT](docs/EFFECT.md) |
| Tables, factories, lists, CRUD | [CRUD](docs/CRUD.md), [DATABASE](docs/DATABASE.md) |
| Who may call an operation, and from where | [OPERATION-POLICY](docs/OPERATION-POLICY.md) |
| Paid jobs and credit budgets | [METERED-JOBS](docs/METERED-JOBS.md) |
| Temporal workers | [TEMPORAL](docs/TEMPORAL.md) |
| Feedback, lifecycle emails | [FEEDBACK](docs/FEEDBACK.md), [LIFECYCLE-EMAILS](docs/LIFECYCLE-EMAILS.md) |
| Web design | [SAAS-UI](docs/SAAS-UI.md) |
| Errors, logs, traces, Sentry, PostHog | [OBSERVABILITY](docs/OBSERVABILITY.md) |
| Setup, CLI, worktrees, releases | [SETUP](docs/SETUP.md), [CLI](docs/CLI.md), [WORKTREES](docs/WORKTREES.md), [DEPLOYMENT](docs/DEPLOYMENT.md) |
| Lint rules | [lint README](packages/tooling/lint/README.md) |

## Project choices

<!-- execution:decision:start -->
Temporal decision: undecided.
Worker types when enabled: rendering, agent-runtime. Temporal service is externally provisioned.
<!-- execution:decision:end -->

<!-- observability:decision:start -->
Observability decisions: local: undecided, staging: undecided, prod: undecided.
Ask the user about an undecided environment. For staging and prod, recommend gcp: a Collector on their own hardware that writes to Google Cloud. Choose off only when they say so.
<!-- observability:decision:end -->

- Setup writes these blocks. The values the template ships with are presets, not the user's decision.
- If a choice you need is undecided, ask the user and wait.
- Record the answer with `pnpm --silent run setup --temporal yes|no --json`, or for telemetry `--environment local|staging|prod --observability console|local|gcp|off`. See [SETUP](docs/SETUP.md).
- Once a choice is saved, state it when you plan related work and do not ask again unless the user wants to switch.

## App structure

Imports flow one way: `packages/domains/*` -> `packages/application` -> `apps/*`. Apps reach domains only through `@tx-agent-kit/application` (`/api` in the browser). If something is missing there, add an operation or a workflow. Do not re-export a domain's service.

Split by feature, not by operation. A feature has the same name in every layer.

The code matches the layout below. When you move code, do not mix the move with a behaviour change.

### `packages/domains/<name>`

Imported as `@domains/<name>`, so an import shows which domain it came from. Entry points:

```text
.                             public Effect services and domain types
/api                          browser-safe schemas, list queries, HTTP errors
/schema                       tables that an /api record or another domain uses
/schema.internal              every other table: sessions, credentials, payment receipts
/testing                      a row factory for every table
```

Inside `src/`:

```text
schema.ts  schema.internal.ts tables, with their checks, indexes and foreign keys
triggers.postgres.sql         rules Drizzle cannot describe, such as an append-only ledger
service.ts                    business rules as Effect services
api.ts                        browser-safe schemas, list queries, HTTP errors
testing.ts                    row factories
```

- Domains own their tables, business rules, typed errors and services. A domain may use another domain's public service, as long as the dependency graph has no cycles.
- `pnpm scaffold:domain` creates a domain with its contract, operations, handlers and tests. Write the business rules by hand.
- Do not add ports, repositories or a Layer per use case without a concrete need.

### `packages/application/src`

```text
features/<name>/
  contract.ts                 browser-safe: path, command, input, output, access, effects
  operations.ts               check access, call the domain, return
workflows/                    work that spans several domains: jobs, billing events, sweeps
platform/                     contract helpers, auth, context, permissions, Layers
```

- Business rules live in `packages/domains`, not here.
- A domain's operations live in the feature folder with the domain's name: if a feature imports `@domains/credits`, `features/credits` must exist. Extra folders are fine. Lint checks this.
- A feature never imports another feature. Work that needs two of them goes in `workflows/`.
- Index files list features and contain no logic.
- Declare an operation once, in its contract, with the helpers in `platform/contract.ts`: `contract`, `listContract` and `bodyContract`, or their `root*` versions when the path has no parameters. The HTTP endpoint, the catalogue behind the CLI, the MCP tools and the web client derive from it. `operations.ts` attaches the server code with `implement(contract, handler)`.

### `apps/web/src`

```text
main.ts                       starts the app
app/                          everything around the pages
  app.ts                      signed in or out, and which view to show
  workbench.ts                signed-in area, organization switching
  route-view.ts               the page for each signed-in route
  settings-view.ts            the page for each settings tab
  shell.ts   shell-*.ts       page frame, header, sidebar, search
  navigation.ts               menu items and who sees them
  layers.ts                   joins every feature's queries
features/
  billing/
    billing-page.ts           layout only
    components/               used by this feature only
    queries.ts                every API read and write for the feature
    testing.ts                fake API responses
    billing.play.test.ts
  auth/  onboarding/  dashboard/  organization/  account/  api-keys/
  feature-board/  feedback/  email/  campaigns/  automation/  credits/
  notifications/  native-jobs/  audit/  admin/  data-explorer/  marketing/
components/
  ui/                         design system: button, dialog, input, table
  shared/                     query-view, section-card, command-form, confirm-action
lib/                          typed routes, API client, errors, analytics, Sentry
testing.ts   testing/          shared test setup
```

- Imports go `app` -> `features` -> `components` and `lib`, never back.
- A feature may import another feature's `queries.ts`, but not its pages or components.
- Routes live in `lib/routes.ts` so features can link to each other without importing `app`.
- A small feature is a page and `queries.ts`. Add `components/` when the page gets long.
- Used by one feature: keep it in that feature. Used by several: `components/shared`. Purely visual: `components/ui`.

### `apps/api/src`

```text
index.ts                      process entry: runs the server until it is told to stop
server.ts                     the HTTP server: address, time limits, finishing open requests
router.ts                     picks the handler for each request
api/                          normal operations
  handlers.ts                 joins every feature's handlers into one router
  <feature>.ts                connects each endpoint to its operation, one line each
  authentication.ts           who is calling
  run-operation.ts            calls packages/application, maps errors
  request-validation.ts       says which part of a malformed request is wrong
routes/                       only what is not a normal operation
  auth.ts                     Better Auth, and the paths we block
  oauth-metadata.ts           /.well-known/*
  stripe-webhook.ts
  private-feedback.ts         token-protected feedback API
  site.ts                     web files, 404s, noindex
  health.ts
middleware/
  request-check.ts   client-ip.ts   rate-limit.ts   telemetry.ts   local-identity.ts
```

- There is no `features/` folder here on purpose. A feature gets one small file in `api/` because the endpoint and operation types have to meet somewhere; leaving an operation out fails type-check. `apps/api` turns HTTP into a call to `packages/application`, so adding an operation should not add logic here.

### `apps/cli` and `apps/mcp`

```text
apps/cli/src/
  cli.ts                      joins the commands
  commands/                   one file per handwritten command: dev, auth, setup, context
    operations.ts             commands generated from the contracts
  execution.ts                runs an operation in this worktree or on a remote profile
  local/                      this worktree: opens its database, or calls a running pnpm dev
  transport.ts   login.ts   profiles.ts
apps/mcp/src/
  server.ts                   lists tools and forwards calls to the API
  selection.ts                holds calls to the pinned organization and workspace
  http.ts                     MCP over HTTP, which apps/api serves at /mcp
  index.ts   stdio.ts         MCP as a command, for an agent that starts its own server
```

- Both are thin: they turn a command or tool call into an operation and print the result.
- Build request URLs with `requestTarget` from `packages/application`. It rejects path values such as `..` that would reach a different endpoint.

### `apps/worker/src`

```text
index.ts                      process entry
background.ts                 what repeats, for each database: events, emails, sweeps
loops.ts                      how a step repeats, and when Sentry hears that it fails
temporal.ts                   connects to Temporal when it is enabled, and runs the jobs
registry.ts                   the handler for each kind of job: add yours here
dispatch.ts                   starts, resumes or cancels a job's workflow
workflows.ts                  runs inside Temporal, so it reads no clock, file or network
activities.ts   metered.ts    load a job, pay for its calls, save its result
```

- One process does all of it. The work itself lives in `packages/application/src/workflows`.

## Code rules

Lint enforces most of these. When a check fails, fix the code.

**Types**

- No type assertions, `!` or `any`, tests included. `as const` is fine. Decode with a schema, narrow with a check, or fix the declaration the value came from.
- No quieter versions of the same thing: written type predicates, function overloads, `declare`, Effect's `cast` and `hole`, the `Function` type, method-style signatures, or a hidden `any` from a library.
- The type `unknown` is banned, in tests too. Data from outside is `Schema.Json` until a schema has decoded it.
- Never write a decoder by hand. Request bodies, files, provider responses and environment JSON go through an Effect Schema.

**Effect**

- A service is a `Context.Service` with a key like `<package name>/<module>/<Service>`, such as `@domains/credits/service/Credits`, next to its `Live` Layer in `service.ts`. Capture dependencies when it is built. Pure rules stay ordinary functions.
- Expected failures are typed errors: `yield* error`, never `throw`. Run Effects only where an app or vendor callback starts, never inside another Effect.
- `packages/application` assembles Layers. The API and the worker start with `runProcess`, which reads the settings, opens the databases and stops cleanly. Keep the signed-in user and tenant scoped to one call (`inTenant`, `withTenantLayer`, `inControl`).

**Errors**

- Name the error that you expect (`catchTag`, `catchIf`, a check of its code), and pass on or log every other one. A new error keeps the old one as its cause.
- Log a failure once, where it ends. An error in the log is an alert in Sentry, a warning is not.
- An API handler answers what the caller did wrong, and throws what we did wrong. Never put what a person typed in the text of an error. See [OBSERVABILITY](docs/OBSERVABILITY.md#errors).

**Data**

- Drizzle tables are the source of truth. Make an API record in `api.ts` with `publicRecord(createSelectSchema(table), { public, private })`. It does not compile until every column is in one of the two lists.
- Read and write a table through the owning domain's service. No raw SQL outside `packages/domains`.
- Every tenant query includes `tenantId`. Look up tenant placement in the directory, and fail closed when it is missing.
- Declare the tables of the tenant shards with `tenantTable`. Its [row-level security](docs/DATABASE.md#row-level-security) catches a forgotten `tenantId`. It is no reason to leave one out.
- Every list returns a page. Define its query once, in `api.ts`, and pass it to `runListQuery` in the service and `listContract` in the contract. A client that needs every row calls `readEveryPage`; server code uses a query without a limit.
- Write atomically with serializable Postgres transactions. Never edit or prune the credit ledger or usage records.
- Reserve credits before paid work, and hold unclear usage for reconciliation instead of refunding it.
- After changing a table or trigger, run `pnpm db:generate` and `pnpm factories:sync`, then commit the results.

**Shape**

- Search existing exports before adding a helper. Helpers that the web app needs too go in `@tx-agent-kit/runtime/errors`, `@tx-agent-kit/query` or `@tx-agent-kit/config`. Merge two functions only when their behaviour and errors match.
- Files stay under 800 lines of code, or 2,000 for tests and composition roots. Non-barrel files stay at or under 25 imports, directories stay at or under 25 non-test `.ts`/`.tsx` files, and relative imports must remain acyclic.
- Functions stay small and flat: at most 120 code lines (60 in HTTP routes and `.handle`/`.handleRaw` callbacks, 80 in worker activities), 35 statements (20 in route handlers), cognitive complexity 15 (10 in route handlers), cyclomatic complexity 15, nesting depth 4, nested callbacks 3, 4 parameters, and 4 mutable `let` bindings per function scope. No nested ternaries and no parameter mutation.
- Satisfy complexity and state limits structurally, never by gaming them with shallow `step1`/`step2` slicing:
  - Model multi-step lifecycles and parser/UI modes as discriminated-union state machines (`switch (state.kind)`) instead of flag soup.
  - Extract a focused stateful class when coordinating mutable traversal or connection state instead of piling up closure `let` bindings.
  - Decode and validate inputs once at the boundary (Effect Schema) so inner domain functions operate on narrow, trusted types with minimal branching.
  - Keep HTTP routes and `.handle` callbacks thin: parse, authorize, delegate to `@tx-agent-kit/application`, and format the response without touching DB drivers or external provider SDKs.
  - Group related function arguments into a single readonly options object rather than passing 5+ positional parameters.
- Server and domain modules (`apps/api`, `apps/worker`, `packages/domains`, `packages/application`) forbid top-level mutable `let`/`var` state and unvalidated dynamic `fetch(target)` targets (use a static URL literal, fixed-origin template, validated URL helper, or `Request`), and tenant-scoped domain services must explicitly filter `tenantTable` queries by `tenantId` in `.where(...)` or `runListQuery`.
- Keep tests clean and honest: no `.only`, `.skip`, commented-out tests, duplicate test titles, conditional `expect(...)`, or assertion-free Vitest tests. Keep workspace `package.json` `dependencies` free of unused packages and avoid em dashes (`\u2014`) across source and docs.
- Run `pnpm audit:quality` on demand to inspect 90-day git churn x cognitive complexity hotspots, temporal co-change pairs, repeated code blocks (>= 8 lines), and structural rule counts.
- If a new capability has no obvious home, have 2-3 subagents propose competing layouts and build the simplest.

**Web**

- `apps/web` is `effect/ui`, `shadcn-effect` and Tailwind. No React, Orval, MSW or Faker, and no server or database imports.
- Colours and radii come from semantic theme tokens.
- To inspect the running app, get `devtoolsMcpUrl` from `pnpm --silent cli dev status --json`. See [CLI](docs/CLI.md#inspect-the-running-web-app).

**Secrets**

- Secret templates contain only `op://` references. No secrets or personal account IDs in git, and none in CLI flags: pass them through `op run`.

## The rules have an owner

- The lint rules, TypeScript configs and `.github/` belong to the owner in `.github/CODEOWNERS`. Do not loosen them to pass a check, and never merge a change to them by bypassing review without the owner's explicit approval.
- Never switch a check off: no `@ts-ignore`, `@ts-nocheck`, lint-disable or `Stryker disable` comments, and no nested lint configuration. A test may use `@ts-expect-error` with a reason.
- The rules about types, data and errors have no exceptions. When code cannot pass one, change the code.

## Tests and checks

Write the failing test first. While you work, run single files of any kind with `pnpm vitest run <file>`. Lint and type-check once at the end. Tests live beside the code they cover; there is no root `tests/` directory.

| Files | Covers | Command |
| --- | --- | --- |
| `*.test.ts` | Rules and services | `pnpm test` |
| `*.integration.test.ts` | Real services and database: migrations, tenant isolation, money, concurrency | `pnpm test:integration` |
| `*.play.test.ts`, `*.story.test.ts` | Web pages and components, with no server or database | `pnpm test:frontend` |
| `*.native.test.ts` | The worker and Temporal | `pnpm test:worker` |
| `*.browser.test.ts` | A few critical journeys, against `pnpm dev` | `pnpm test:browser` |
| Files in `mutation.floors.json` | Whether tests notice a changed money or permission rule | `pnpm test:mutation` |

- Final gate: `pnpm lint`, `pnpm type-check`, `pnpm agents:check` and `pnpm db:check`.
- `mutation.floors.json` lists the files that hold pure money and permission rules, each with the percentage of small deliberate changes its unit tests must catch. The run takes about half a minute. When it fails, add the missing test. When you write a new file of such rules, add it to the list. A pull request may not lower a number or drop a file.
- Run Stryker only through `pnpm test:mutation`, which uses separate processes. In Stryker's default threads, a test that changes `HOME` still writes to your real home folder.
- After changing an operation, run `pnpm exec tsx scripts/generate-agent-instructions.ts`. Never edit `docs/generated` by hand.
- After changing setup, database scoping, native routing, worktree cleanup, a compose file or `.dockerignore`, also run `pnpm test:hermetic`.
- After changing a scaffolder or its templates, also run `pnpm test:scaffold`. It adds three domains to a fresh clone and runs every check on the result.
- Replace external providers with test Layers or recorded HTTP ([http-vcr](packages/tooling/http-vcr/README.md)). Ordinary tests need no `pnpm dev` and no credentials.

## Local worktrees

- Create, check, stop and remove worktrees with `pnpm worktree:create` and `pnpm worktree`. Remove only clean, merged ones.
- `pnpm dev` and the CLI share the worktree's data, ports and lock. Take ports, database URLs and Temporal prefixes from the worktree manifest. Never copy `state/` between checkouts.
- Never stop shared services or the external Temporal service as part of other work. `pnpm infra:stop --yes` is the only command that stops this repository's shared services.
