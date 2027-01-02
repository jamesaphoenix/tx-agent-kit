# Lint tooling

`pnpm lint` runs Oxlint, project invariants and the official Effect 4 semantic diagnostics. There are no separate root boundary scripts.

```sh
pnpm lint
pnpm lint:oxlint
pnpm lint:project
pnpm exec tsx packages/tooling/lint/sync-factories.ts --fix
pnpm exec vitest run packages/tooling/lint
```

## Source rules

The root `.oxlintrc.json` loads `plugin.mjs`. Custom rules visit the AST already parsed by Oxlint and report named diagnostics with source locations. They also work through Oxlint's editor integration. They do not need a build, TypeScript loader, database, Worker or running server.

| Rule                                    | Severity                        | Invariant                                                                                                                                                              |
| --------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-kit/max-file-lines`              | `error`                         | Tiered file code-line cap (`800` lines default modules, `2,000` lines composition roots/tests) with SOLID/DRY/KISS de-duplication and 2-3 subagent modular architecture guidance               |
| `agent-kit/max-lines-per-function`      | `error`                         | Tiered substantive code-line cap per function (`120` default, `60` in `apps/api/src/routes/**` and `.handle`/`.handleRaw` callbacks, `80` in `apps/worker/src/activities*`), exempting `Layer.effect`, `Layer.scoped`, `Context.Service` `make`, and `HttpApiBuilder.group` outer wrappers |
| `agent-kit/cognitive-complexity`        | `error`                         | SonarSource cognitive complexity cap (`<= 15` default, `<= 10` in HTTP routes and `.handle`/`.handleRaw` callbacks)                                                    |
| `agent-kit/max-statements`              | `error`                         | Statement cap per function (`<= 35` default, `<= 20` in HTTP routes and `.handle`/`.handleRaw` callbacks) to prevent line-packing                                       |
| `agent-kit/max-mutable-bindings`        | `error`                         | Caps mutable `let`/`var` bindings at `<= 4` per function scope to steer code toward discriminated-union state machines or focused stateful classes                      |
| `agent-kit/max-imports`                 | `error`                         | Caps static imports at `<= 25` per non-barrel file to curb fan-out and God-module sprawl                                                                                |
| `agent-kit/no-module-mutable-state`     | `error`                         | Bans top-level mutable `let`/`var` declarations in `apps/api`, `apps/worker`, `packages/domains`, and `packages/application` to prevent cross-request state leaks       |
| `agent-kit/no-unvalidated-fetch`        | `error`                         | Outbound SSRF guard requiring server-side `fetch()` targets to be static literals, fixed-origin templates, validated URL helpers, or `Request` instances                |
| `agent-kit/tenant-query-scoping`        | `error`                         | Requires explicit `tenantId` filtering in `.where(...)` and `runListQuery()` calls on `tenantTable` tables inside tenant-scoped domain services                         |
| `eslint/eqeqeq`, `prefer-const`, `no-var`, `array-callback-return`, `no-unreachable-loop`, `no-self-compare`, `no-implied-eval`, `no-new-func`, `no-unmodified-loop-condition` | `error` | Core JS correctness and hygiene guardrails |
| `oxc/no-accumulating-spread`, `branches-sharing-code`, `misrefactored-assign-op` | `error` | Prevents O(n^2) loop spreads, duplicate branch code, and misrefactored assignment operators |
| `import/no-self-import`, `no-mutable-exports`, `no-duplicates` | `error` | Clean module import hygiene |
| `unicorn/no-document-cookie`            | `error`                         | Bans direct `document.cookie` mutation                                                                                                                                  |
| `typescript/no-misused-promises`, `switch-exhaustiveness-check`, `return-await` | `error` | Type-aware async safety and exhaustive union switches |
| `vitest/no-focused-tests`, `no-disabled-tests`, `no-commented-out-tests`, `no-identical-title`, `no-conditional-expect`, `expect-expect` | `error` | Anti-test-gaming rules in `**/*.test.ts(x)` (`node:test` browser/build tests exempt from `expect-expect`) |
| `eslint/max-depth`                      | `error`                         | Maximum block nesting depth of `4`                                                                                                                                      |
| `eslint/max-nested-callbacks`           | `error`                         | Maximum nested callback depth of `3` (tests exempt)                                                                                                                     |
| `eslint/max-params`                     | `error`                         | Maximum `4` parameters per function; group related inputs into a readonly options object                                                                                |
| `eslint/complexity`                     | `error`                         | Maximum cyclomatic complexity of `15`                                                                                                                                   |
| `eslint/no-nested-ternary`              | `error`                         | Bans nested ternary expressions                                                                                                                                         |
| `eslint/no-param-reassign`              | `error`                         | Bans mutating function parameters and their properties (`{ props: true }`)                                                                                              |
| `eslint/no-restricted-imports`          | `error`                         | In `apps/api/src/routes/**` and `apps/api/src/api/**` (non-test), blocks direct DB (`@tx-agent-kit/db`, `drizzle-orm`, `pg`) and external provider SDK imports           |
| `agent-kit/feature-boundaries`          | `error`                         | Features never import each other. In the web app, another feature's `queries.ts` is the one exception, `components` and `lib` never import a feature, and a feature never imports `app` |
| `agent-kit/import-boundaries`           | `error`                         | Imports flow `packages/domains` -> `packages/application` -> `apps`, never back up, and apps reach domains only through application. Public package APIs, `/api` and `/schema` subpaths, domain-relative imports, inert database registry and client-only browser imports                                   |
| `agent-kit/effect-core`                 | `error`                         | Typed failures rather than throws, no `new Promise(...)`, Effect orchestration rather than async functions, and Effect/runtime `run` only at platform boundaries       |
| `agent-kit/domain-schema`               | `error`                         | Literal-named Drizzle tables declared only in their domain's `src/schema.ts` or `src/schema.internal.ts`                                                               |
| `agent-kit/domain-layout`               | `error`                         | Flat domain layout under `packages/domains/<owner>/src/`; no speculative ports/adapters/repositories/application/use-cases/infrastructure/controllers/dtos folders     |
| `agent-kit/no-unknown`                  | `error`                         | The type `unknown`, `Schema.Unknown` and `Schema.Any` are banned in all source and tests. Data from outside is `Schema.Json` until a schema has decoded it                  |
| `agent-kit/financial-writes`            | `error`                         | Credits domain write ownership and immutability across all 7 financial/metering tables, including interpolated SQL template literals                                   |
| `agent-kit/observed-callback`           | `error`                         | Preserve Effect trace context by never nesting Effect runners inside `observedCallback`                                                                                |
| `agent-kit/operation-policy`            | `error`                         | Require explicit literal policy booleans and non-empty surface exclusion reasons on every operation; in a feature `contract.ts` the types require the policy                                                                  |
| `agent-kit/api-surface`                 | `error`                         | Keep `packages/query`, `packages/domains/*/src/api.ts`, `packages/application/src/api.ts` and every application `contract.ts` browser-safe without `schema.internal`, services, DB drivers, `node:*`, `pg`, or `stripe`. A schema made from a table must go through `publicRecord`, which lists every column as public or private   |
| `agent-kit/no-per-request-router-build` | `error`                         | Build Effect `HttpApiBuilder.toWebHandler` / `HttpRouter` at module scope rather than inside per-request `fetch()` handlers                                            |
| `agent-kit/workspace-escape`            | `error`                         | Block deep relative imports (`../../../`) crossing workspace package or `scripts/` boundaries across `apps/{api,worker,cli,mcp,web}`, `packages/*`, and `scripts/`     |
| `agent-kit/declared-imports`            | `error`                         | Every package that production code imports is listed in the `package.json` next to it. One that is only found through the root folder is missing from the production image |
| `agent-kit/no-raw-db-outside-domains`   | `error`                         | Ban raw Drizzle `.select`/`.insert`/`.update`/`.delete` calls inside `packages/application` and `apps` outside owning domain services                                  |
| `agent-kit/effect-platform-io`          | `error`                         | Prefer `@effect/platform-node` (`FileSystem`, `Command`, `Path`) over raw `node:fs` / `node:child_process` in `apps/cli/src` and `packages/local-runtime/src`          |
| `agent-kit/effect-ui`                   | `error`                         | Enforce Effect UI discipline in `apps/web/src`: ban legacy React/MSW/Faker imports and raw `fetch()` outside `AppClient`/`AuthClient`                                 |
| `agent-kit/enforce-drizzle-list-query`  | `error`                         | Require `runListQuery` from `@tx-agent-kit/runtime` instead of manual `.offset()` pagination in domain list endpoints |
| `agent-kit/no-raw-sql`                  | `error`                         | Database access outside `packages/domains` goes through Drizzle and the owning domain service |
| `agent-kit/schema-decoders`             | `error`                         | External data is decoded with Effect Schema: no `JSON.parse` in production code, `response.json<T>()` or hand-written field-checking type guards |
| `typescript/consistent-type-assertions` | `error`                         | No `as T` or `<T>x` anywhere, tests included; `as const` is allowed |
| `typescript/no-non-null-assertion`      | `error`                         | No `x!`; narrow or assert the value exists |
| `typescript/no-explicit-any`            | `error`                         | No explicit `any` anywhere, tests included |
| `typescript/no-unsafe-function-type`    | `error`                         | No `Function` type; write the parameters and the result |
| `typescript/method-signature-style`     | `error`                         | Write `save: (note: Note) => void`, not `save(note: Note): void`. TypeScript lets the method form accept an implementation that takes fewer inputs |
| `typescript/no-unsafe-*`                | `error`                         | Type-aware: a value typed `any` by a library cannot be returned, assigned, passed, called or read in production code. Tests are exempt because Vitest matchers return `any` |
| `agent-kit/no-type-escapes`             | `error`                         | No written type predicate, `!` on a declaration, overload or `declare`, and no import that reaches Effect's `cast` or `hole`. `packages/query/src/narrow.ts` holds the only predicates |
| `agent-kit/no-swallowed-errors`         | `error`                         | Every error is named (`catchTag`, `catchIf`, a check of its code), passed on or logged. No `catch {}`, no handler that takes no error, no `Effect.ignore` without `log`, `Effect.option` or `Effect.orElseSucceed`. Tests are no exception |
| `eslint/preserve-caught-error`          | `error`                         | An error thrown in a `catch` has the caught one as its `cause` |

Each custom rule has a co-located `*.test.ts` using Oxlint's native RuleTester. `plugin.test.ts` also invokes the real CLI with the real configuration against disposable files, proving registration, diagnostics, native-rule scope and nested-directory execution. Preserve these assertions when changing enforcement.

JavaScript plugins remain an upstream alpha API. Oxlint is pinned to **1.86.0**, including the tooling package, and upgrades must pass the rule and CLI tests. The `.mjs` implementations use checked JSDoc types from the installed RuleTester API; the repository type check includes them.

## Project invariants

`check-project.ts` runs once after Oxlint. It reconciles domain table declarations across both `src/schema.ts` and `src/schema.internal.ts` against the actual Drizzle control/tenant registries, requires non-null `tenantId` (`notNull === true`) on every tenant table, verifies test factory coverage, checks declared workspace dependencies and relative module imports (Tarjan SCC across `apps/` and `packages/`) for cycles, enforces the flat-folder sprawl cap (`<= 25` non-test `.ts`/`.tsx` files per directory), flags unused runtime dependencies in workspace `package.json` manifests, bans em dashes (`\u2014`) across source and docs, requires each package in `packages/domains/<name>` to be called `@domains/<name>`, requires `packages/application/src/features/<name>` to exist for every `@domains/<name>` a feature imports, keeps the services of domains out of what `@tx-agent-kit/application` exports, scans for hardcoded Cloudflare account IDs / live secrets, verifies no `schema.internal.ts` export leaks into `/api` or `apps/web/src`, and rejects comments and nested configuration that switch the compiler, the linter or mutation testing off. That last check lives here because a disable comment would silence an Oxlint rule that looked for it.

Run `pnpm audit:quality` on demand for a read-only diagnostic report of 90-day `git churn x cognitive complexity` hotspots, temporal co-change pairs, repeated normalized code blocks (`>= 8` substantive lines), and structural rule counts (`--json` supported).

Use `pnpm exec tsx packages/tooling/lint/sync-factories.ts --fix` to automatically scaffold missing `makeTableFactory(...)` entries in domain `src/testing.ts` files (inferring non-null FK and ownership required columns with no database default).

Domain directories are discovered at invocation time and memoized per repo root. Newly scaffolded domains receive the same rules and ownership checks without editing a domain-name allowlist. Root configuration and tooling are copied into newly scaffolded projects.

The rules about types, data and errors have no exceptions. `configuration.test.ts` fails when an override in `.oxlintrc.json` names one of them.

## Protecting the rules

`.github/CODEOWNERS` names the files that decide what passes, and the ruleset in `.github/rulesets/main.json` sends every change to `main` through a pull request. **The ruleset does not enforce the owner's review yet.** With `required_approving_review_count` at 0, GitHub merged a pull request that changed these files without an approval. Setting it to 1 blocks the merge, for every pull request. Until then the owner reads these changes before they merge because `AGENTS.md` says so, not because GitHub insists.

GitHub does not copy rulesets into a new repository. In a new project, put its owner in `CODEOWNERS`, then run:

```sh
gh api --method POST "repos/{owner}/{repo}/rulesets" --input .github/rulesets/main.json
```

To enforce it, give agents their own GitHub account without administrator rights, then set the count to 1. GitHub does not let anyone approve their own pull request, so when agents share the owner's account the owner can only merge with "bypass rules", and so can the agent. Agents must not do that: merging a change to these files needs the owner's explicit approval.

## Effect semantic diagnostics

`pnpm lint:effect` invokes the pinned official language-service CLI against the root TypeScript configuration with errors and warnings enforced. The editor plugin uses that same configuration. Compiler patching is unnecessary; `pnpm type-check` and Effect semantic checking remain separate required gates.

All configured correctness and anti-pattern diagnostics support Effect 4. V3-only checks stay disabled. Ordinary style suggestions do not fail CI. See [Effect configuration](../../../docs/EFFECT.md#strict-typescript-and-effect-4-editorci-diagnostics) for the policy and editor setup. The co-located regression exercises both the real CLI and tsserver, including a negative fixture ordinary TypeScript accepts. Fixtures use disposable ignored state and are removed after testing.
