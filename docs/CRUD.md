# Factories, pagination and CRUD resources

Drizzle (`drizzle-orm@1.0.0-rc.4`) remains authoritative. Domain-owned `testing.ts` exports typed row builders created with `makeTableFactory` from `@tx-agent-kit/testing` through each domain's `/testing` entry point. Every registered table, including server-only tables in `schema.internal.ts`, requires a factory entry in `testFactories`. Relationship and tenant/workspace inputs are explicit (`required: [...]`); builders never silently create related rows. Pass overrides for deterministic scenarios.

Run `pnpm factories:sync` after adding or changing tables to keep domain `testing.ts` builders in sync. The project checker (`pnpm lint:project`) enforces 100% table/factory parity and public `/testing` exports. Oxlint (`agent-kit/import-boundaries`) rejects testing imports from production code.

Domain `/api` subpaths derive Effect 4 schemas directly from public Drizzle tables via `drizzle-orm/effect-schema`, and `@tx-agent-kit/application/api` composes them into `EdgeApi` (`effect/http-api`) and `makeEdgeClient`. No Orval, Faker, MSW, or hand-maintained duplicate API row models are needed.

```sh
pnpm scaffold:domain notes --scope workspace --fields title:text,priority:integer,published:boolean
```

The scaffold writes `features/<name>/contract.ts` (operations named `<name>_list`, `_get`, `_create`, `_update` and `_remove`, plus a resource descriptor), `operations.ts`, the API handlers and an integration test. `pnpm lint:project` checks that every such operation is registered in `resources.ts` with the right method. Business operations are written by hand.

Lists use `@tx-agent-kit/query`:
- Declare `defineListQuery({ name, defaultSort, sortable, filters })` in the domain's browser-safe `/api` module.
- Bind the Drizzle table and execute it in server `service.ts` with `defineTableListQuery(table, ...)` and `runListQuery(db, table, spec, input, { scopeKey, where, dialect })` from `@tx-agent-kit/query/drizzle`. For a join or chosen columns, use `runListQueryFrom` and pass the select as `from`.
- Oxlint (`agent-kit/enforce-drizzle-list-query`) verifies list query specs stay bound to real Drizzle columns.
- Cursors are opaque, bound to resource, scope (`tenantId` / `workspaceId`), sort, and declared field filters. Reusing a cursor in another scope or filter fails validation.
- Default page size is 25 and maximum is 100. Lists return `{ data, nextCursor, hasNextPage }`.

In `apps/web`, `ResourceExplorer` and domain pages consume `EdgeClient` queries and commands directly in `effect/ui` with `shadcn-effect` primitives (`Table`, `Card`, `Empty`, `Alert`, `AlertDialog`, `Skeleton`). Members can read; administrators receive mutation controls backed by server-side authorization checks.

After changing operations, sync generated agent references with `pnpm exec tsx scripts/generate-agent-instructions.ts` and verify with `pnpm agents:check`. Run `pnpm test:frontend` without a database or dev server, and keep real database tests (`pnpm test:integration`) for constraints, isolation and authorisation.
