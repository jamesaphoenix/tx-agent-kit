# Factories, pagination and CRUD resources

Drizzle (`drizzle-orm@1.0.0-rc.4`) remains authoritative. Domain-owned `testing.ts` exports typed row builders created with `makeTableFactory` from `@tx-agent-kit/testing` through each domain's `/testing` entry point. Every registered table, including server-only tables in `schema.internal.ts`, requires a factory entry in `testFactories`. Relationship and tenant/workspace inputs are explicit (`required: [...]`); builders never silently create related rows. Pass overrides for deterministic scenarios.

Run `pnpm factories:sync` after adding or changing tables to keep domain `testing.ts` builders in sync. The project checker (`pnpm lint:project`) enforces 100% table/factory parity and public `/testing` exports. Oxlint (`agent-kit/import-boundaries`) rejects testing imports from production code.

## Records

A domain's `api.ts` makes each API record from its table. Types, nullability and enums come from the table. Only the choice of public columns is written by hand:

```ts
export const NoteSchema = publicRecord(
  createSelectSchema(notes, { labels: () => Schema.JsonObject }),
  {
    public: ["id", "title", "labels", "createdAt"],
    private: ["claimToken"],
  },
);
```

- A column in neither list does not compile. The error asks `Is "claimToken" public or private?`, so a new column cannot be forgotten or reach a response by accident.
- Give a JSON column its type, as a function so that nullability still comes from the table.
- Put a table the API never shows in `schema.internal.ts`. Lint keeps that file out of `api.ts` and the web app.
- The web app imports `api.ts`, so its JavaScript contains the names of these tables' columns, private ones included. It never contains their data.
- Write request bodies by hand, because they hold business rules. Reuse a field, such as `NoteSchema.fields.title`, where that is shorter.
- To leave the private columns out of a query as well, select `recordColumns(notes, NoteSchema)`.

## New domain

```sh
pnpm scaffold:domain notes --scope workspace --fields title:text,priority:integer,published:boolean
```

The scaffold writes the domain (table, record, list query, service, factory), `features/<name>/contract.ts` (operations named `<name>_list`, `_get`, `_create`, `_update` and `_remove`, plus a resource descriptor), `operations.ts`, the API handlers and an integration test. `pnpm lint:project` checks that every such operation is registered in `resources.ts` with the right method. Business operations are written by hand.

## Lists

Lists use `@tx-agent-kit/query`:
- Define each list query once, in the domain's `api.ts`: `defineListQuery({ name, defaultSort, sortable, filters })`.
- Run it in the service with `runListQuery(db, table, NoteListQuery, input, { scopeKey, where, dialect })` from `@tx-agent-kit/query/drizzle`. For a join or chosen columns, use `runListQueryFrom` and pass the select as `from`.
- Sort and filter names are the table's columns. Any other name, such as a joined column, does not compile until `columns` says which column it is.
- Oxlint (`agent-kit/enforce-drizzle-list-query`) rejects `.offset()` in a domain service.
- Cursors are opaque, bound to resource, scope (`tenantId` / `workspaceId`), sort, and declared field filters. Reusing a cursor in another scope or filter fails validation.
- Default page size is 25 and maximum is 100. `runListQuery` returns `{ items, nextCursor, prevCursor, hasMore, limit }`, and `total` when the input has `includeTotal`.

## Web and tests

In `apps/web`, `ResourceExplorer` and domain pages consume `EdgeClient` queries and commands directly in `effect/ui` with `shadcn-effect` primitives (`Table`, `Card`, `Empty`, `Alert`, `AlertDialog`, `Skeleton`). Members can read; administrators receive mutation controls backed by server-side authorization checks.

After changing operations, sync generated agent references with `pnpm exec tsx scripts/generate-agent-instructions.ts` and verify with `pnpm agents:check`. Run `pnpm test:frontend` without a database or dev server, and keep real database tests (`pnpm test:integration`) for constraints, isolation and authorisation.
