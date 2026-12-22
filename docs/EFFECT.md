# Effect services, composition and tests

Imports flow from apps into application programs, then domain services and runtime primitives. Sibling domains can import public service APIs when the package dependency graph stays acyclic. Keep cross-domain workflows in `packages/application`. The database registry (`packages/db`) imports only domain `/schema` and `/schema.internal` exports and never gathers services.

## Service ownership

Each domain owns its tables (`schema.ts` and optional `schema.internal.ts`), browser-safe `/api` contracts and `@tx-agent-kit/query` definitions, rules, `testing.ts` factories, and Effect services. A service uses a deterministic key (`<package name>/<module>/<Service>`), captures dependencies in `make`, exposes Effect methods, and declares an open `Live` Layer beside the class. See `packages/domains/credits/src/service.ts`:

```ts
export class Credits extends Context.Service<Credits>()(
  "@domains/credits/service/Credits",
  {
    make: Effect.gen(function* () {
      const { tenantClient: db, tenantId } = yield* Database;
      return {
        // Query result types come from the typed Drizzle table.
        ledger: () =>
          attempt(() =>
            db
              .select()
              .from(creditLedger)
              .where(eq(creditLedger.tenantId, tenantId)),
          ),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
```

The snippet illustrates the pattern; the real service includes atomic financial operations and `runListQuery` cursor pagination. Pure calculations and row builders stay ordinary functions. Avoid a service or Layer per individual use case. Split a substantial implementation into another domain file when it has its own capability or dependencies (for example `metering.ts`, `campaigns.ts`, or `payments.ts`).

`ControlDatabase` supplies the control Drizzle Postgres client. `Database` supplies typed control/tenant clients and the tenant id. Postgres pools are opened through `openNodeAppEnv` / `openDatabaseBindings` and disposed cleanly at the server, CLI, or test boundary. Ordinary `.select().from(typedTable)` infers selected columns and nullability. Runtime schemas validate transport values; migrations and real Postgres tests verify constraints.

`ControlDatabase` intentionally requires only the control client. Better Auth's account and organization callbacks can run before a tenant has been selected or placed in a shard. `AuthGuards` therefore depends on `ControlDatabase`; requiring `Database` there would force callbacks to fabricate a tenant ID and shard. Domain services that access tenant data require the tenant-scoped `Database` capability.

Layers have three owners: the domain keeps its open service Layer beside the service; `packages/application` composes reusable service graphs and cross-domain dependencies; app entry points supply concrete bindings, provider configuration and resource lifecycles. Shared database provisioning helpers live in `@tx-agent-kit/runtime` and can be used by every entry point. Keep API/CLI/Worker startup details out of the reusable service graph. MCP calls the API through a service binding and does not build its own database graph. `makeApplicationLayer()` is the shared invocation-scoping helper; its callers supply the bindings and selected tenant.

## Application composition

`packages/application/src/platform/layers.ts` assembles open domain Layers with database infrastructure. `makeApplicationLayer()` creates a fresh Layer for each invocation, preventing implicit Layer memoization from retaining a previous tenant. `inTenant()` and `withTenantLayer()` resolve directory placement before building the scoped Layer through `provideScoped()`. `inControl()` provides the global control context.

```ts
const program = inTenant(
  env,
  tenantId,
  Credits.use((service) => service.account()),
  Credits.Live,
);
const result = await run(program);
```

The awaited `run()` (or `Effect.runPromise` / `NodeRuntime.runMain`) belongs at an app or test entry point. Application programs themselves compose Effects. Feature handlers call one domain service or a workflow. `implement()` types each handler from its contract, and validates raw user/API input and every result. `createApplication().execute()` and `invoke()` reauthenticate the real credential and check current permissions before running a handler.

Expected failures use the typed `DomainError` channel (`Schema.TaggedError` / `Data.TaggedError`). Because Effect 4 tagged errors are yieldable, fail directly with `return yield* failure("invalid", "...")` rather than wrapping in `Effect.fail(...)`. Vendor Promise calls enter through `attempt()`, which preserves typed failures and provider causes. Recover with `Effect.catch` or `Effect.catchTag`; JavaScript `try/catch` around `yield*` does not recover typed Effect failures. Recoverable Stripe errors retain payment-intent details for 3DS and reconciliation. Better Auth callbacks translate failures into the vendor's `APIError`. Effects run at those boundaries only.

Every error the API sends has the same three fields: `_tag`, `code` and `message`. `packages/runtime/src/errors.ts` has one class and one HTTP status for each `DomainErrorCode`. `toHttpError()` turns a failure into its class, and `failureResponse()` answers in the same shape outside the typed API, for example from the rate limiter. A database or provider that does not answer is `unavailable` (503), never `unauthorized`: a client that gets a 401 may sign the person out.

## Real infrastructure and substitutions

Supply infrastructure before constructing a dependent service. Do not provide the live dependency first and attempt to override it after the service has captured it. `createApplication(env, { email })` accepts an explicit email Layer before constructing Better Auth callbacks:

```ts
const messages: string[] = [];
const email = Layer.succeed(EmailDelivery, {
  send: (to, subject, text, key) =>
    Effect.sync(() => {
      messages.push(`${key}: ${to}: ${subject}: ${text}`);
    }),
});
const app = createApplication(env, { email });
```

Production composition uses `emailDeliveryLayer()` with configured Resend transport. Recharge uses the `StripePayments` capability: application composition supplies `stripePaymentsLayer()`, while tests supply a recording or failing Layer against the real local database. `rechargeSweep()` keeps its provider requirement open; `sweepRecharge()` is the composition convenience used by Workers.

## Test placement

| Scope | Location | Infrastructure |
| --- | --- | --- |
| Pure rule or provider serialization | Beside the owning rule/service, `*.test.ts` | Explicit recording/failing Layer or `@tx-agent-kit/http-vcr` |
| Domain persistence, migrations and concurrency | Beside the domain service, `service.integration.test.ts` | Pure Node.js and isolated Postgres schemas (`test_*`) |
| Frontend UI flows and component stories | Beside the page/component, `*.play.test.ts` / `*.story.test.ts` | `@effect/vitest`, `HtmlPlay` / `HtmlScene` / `Story`, `makeWebTestEnv` in happy-dom (no Worker/DB) |
| Cross-domain use case | Beside the application workflow, `*.integration.test.ts` | Real local services plus substituted external providers |
| Production container build | `Dockerfile` and `scripts/deploy/compute-image-inputs.mjs` | Multi-stage Node 24 build and content-addressed image hash |
| Critical browser journey | Beside the app source, `*.browser.test.ts` | Real local API, Playwright browser and controlled fixtures |
| Live provider/deployment canary | Beside the relevant adapter/entry point | Explicit staging profile and provider credentials |

A test can span several boundaries and still belong beside the entry point that owns the observable behavior. It need not exercise every scenario through HTTP: test orchestration directly where HTTP adds no relevant behavior. Shared harness utilities contain setup and cleanup, while product assertions stay with their owner. There is no root `tests/` directory.

`pnpm test:integration` runs pure Node integration tests against isolated `test_*` Postgres schemas (`@tx-agent-kit/testing/postgres`) when `TEST_POSTGRES_ADMIN_URL`, `TEST_POSTGRES_URL`, or `DATABASE_URL` is set, or starts and removes an invocation-owned `postgres:17-alpine` Docker container (`scripts/test-postgres.ts`). Neither path uses developer data or live credentials. See [database setup](DATABASE.md). Tests never reuse persistent worktree state or need a running dev server, and dispose owned resources cleanly in `vitest.onClose(...)`. Live provider success still requires separate staging validation.

## Frontend testing without background infrastructure

`pnpm test:frontend` runs real `effect/ui` pages, `shadcn-effect` components, reactive queries/commands, and routing in happy-dom using `@effect/vitest`, `effect/ui/html/testing` (`HtmlPlay`, `HtmlScene`, `HtmlLocator`), and `effect/ui/testing` (`Locator`, `Story`).

The shared test harness lives in `apps/web/src/testing.ts` (`makeWebTestEnv`), with assertions co-located beside each page or component. `makeWebTestEnv` wires `TestHost`, `TestHtmlHost`, `TestGlobalEvents`, `TestAnimationFrames`, an in-memory `Router`, `EdgeClientTest` (decoding through the real `EdgeApi` contract), `AuthClientTest`, and `StripeServiceTest` into a single explicitly scoped Layer (`env.provide`). Each test starts with fresh deterministic state and disposes all scopes and listeners automatically on completion. These tests never start a database, a dev server, or provider connections, and test layers are blocked from production code by Oxlint.

Loading states, empty/error states, form validation and submission, pagination/filtering, navigation, notifications, and scoped mounts (such as `StripeMount`) belong here. Native services and bundled entry-point tests still prove authorization, real persistence, migrations and platform bindings. Browser journeys (`pnpm test:browser`) prove the actual browser/runtime integration.

Worker Postgres activities receive the narrow `DatabaseEnv` capability, resolve canonical placement and use `inTenant` with the same open public services. They do not fabricate authenticated user identities. Effects still run only at the worker activity/process boundary.

## Concrete internal types

`unknown` is restricted to reviewed incoming user/API declarations that decode data with an Effect Schema immediately. Do not assert types (`as T`, `!`, `any`) or check fields by hand: a schema, a narrowing check or a better declaration proves the type. Operation handlers, services, results, persisted JSON, activity contracts and test fixtures carry concrete types. Dynamic JSON uses `JsonValue` or `JsonObject`, which reject functions, undefined values and non-JSON objects at validation. Project handlers should refine those JSON inputs into their own job contracts.

The operation catalog preserves each definition's input/output schema and derives the union of actual results for dynamic command lookup. Generic UI helpers retain their caller's result type instead of erasing it. Provider errors become typed `DomainError` failures with JSON-compatible causes. Native completion API requests decode status and result before calling services.

`agent-kit/validated-input` rejects explicit `unknown` declarations, arrays, aliases, returns, assertions and `Schema.Unknown` in all source and tests. Its reviewed decoder list, declaration position, explanatory comment and decoder check limit exceptions to raw input slots. This is an AST rule, not general data-flow analysis: decoder changes still require boundary tests. Vendor libraries keep their own generic schema/database constraints; the starter does not redefine those constraints as internal payload types.

## Strict TypeScript and Effect 4 editor/CI diagnostics

Root `tsconfig.json` enables `strict`, `exactOptionalPropertyTypes`, and `verbatimModuleSyntax`, and loads pinned `@effect/language-service` for the entire workspace. Select the workspace TypeScript version in your editor. `.vscode/settings.json` configures the SDK location and prompt for both older and newer VS Code settings names. Other tsserver-based editors must load the workspace TypeScript plugins.

`pnpm lint` runs Oxlint (`--deny-warnings`), project invariants (`pnpm lint:project`), and the official Effect diagnostics CLI (`pnpm lint:effect`). `pnpm lint:effect` fails on any error or warning. Plain `pnpm type-check` runs `tsc --noEmit` separately. The full-workspace diagnostics process uses a 4 GiB heap allowance. No compiler patch or prepare hook modifies TypeScript or the shared pnpm store.

The policy promotes Effect v4 correctness and anti-pattern diagnostics to `"error"`:
- Core correctness: `floatingEffect`, `missingEffectContext`, `missingEffectError`, `missingLayerContext`, `missingReturnYieldStar`, `missingStarInYieldEffectGen`, `leakingRequirements`, `anyUnknownInErrorContext`, `effectFnImplicitAny`, `classSelfMismatch`, `duplicatePackage`, `outdatedApi`, `outdatedEffectCodegen`, `overriddenSchemaConstructor`, `unsupportedServiceAccessors`.
- Anti-patterns and v4 safety: `catchUnfailableEffect`, `deterministicKeys`, `effectFnIife`, `effectGenUsesAdapter`, `effectInFailure`, `effectInVoidSuccess`, `extendsNativeError`, `globalConsoleInEffect`, `globalErrorInEffectCatch`, `globalErrorInEffectFailure`, `instanceOfSchema`, `layerMergeAllWithDependencies`, `lazyPromiseInEffectSync`, `multipleEffectProvide`, `nestedEffectGenYield`, `redundantSchemaTagIdentifier`, `returnEffectInGen`, `runEffectInsideEffect`, `schemaStructWithTag`, `serviceNotAsClass`, `strictEffectProvide`, `tryCatchInEffectGen`, `unknownInEffectCatch`, `unnecessaryFailYieldableError`, `unsafeEffectTypeAssertion`.
- V3-only diagnostics (`nonObjectEffectServiceType`, `schemaSyncInEffect`, `scopeInLayerEffect`, `missingEffectServiceDependency`, `schemaUnionOfLiterals`) stay `"off"`.

A regression in `packages/tooling/lint/effect-diagnostics.test.ts` checks enabled diagnostic names against the installed package's v4 support table, verifies CLI failure/pass behavior, and verifies tsserver parity without cloud credentials, a dev server, or a database.

Intentional negative type fixtures can name the exact diagnostic they provoke using `@effect-diagnostics-next-line`. Unused directives are errors. Production code must fix its diagnostics rather than suppress them.

Upstream reference: [Effect language-service configuration and diagnostic support](https://github.com/Effect-TS/language-service).

See [CRUD.md](CRUD.md), [METERED-JOBS.md](METERED-JOBS.md) and [OBSERVABILITY.md](OBSERVABILITY.md) for factory coverage, `@tx-agent-kit/query` cursor resources, native budgets and distributed telemetry.
