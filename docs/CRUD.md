# Factories, pagination and CRUD resources

Drizzle (`drizzle-orm@1.0.0-rc.4`) remains authoritative. Domain-owned `testing.ts` exports typed row builders created with `makeTableFactory` from `@tx-agent-kit/testing` through each domain's `/testing` entry point. Every registered table, including server-only tables in `schema.internal.ts`, requires a factory entry in `testFactories`. Relationship and tenant/workspace inputs are explicit (`required: [...]`); builders never silently create related rows. Pass overrides for deterministic scenarios.

Every builder takes a factory context first, which numbers its ids and unique values: `userFactory.insert(workerContext, db, { email })`. `workerContext` has its own namespace in each Vitest worker, so workers can share a database. `makeFactoryContext({ namespace, start })` makes another one, for fixed values. A column without an override gets its declared default, then null if it may be null, then an example for its type and name. The database assigns serial and identity columns. A type without a rule throws: give that column a value in the factory's `defaults`.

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

Every list returns one page: `{ items, nextCursor, prevCursor }`, and `total` when the caller asks for it with `includeTotal`. A page has 25 rows by default and at most 100.

To declare a list:

- Define its query once, in the domain's `api.ts`: `defineListQuery({ defaultSort, sortable, filters })`.
- Run it in the service with `runListQuery(db, NoteListQuery, input, { table: notes, where })` from `@tx-agent-kit/runtime`. `where` says which rows the caller may see, so it cannot be left out. The caller's own filters come on top of it.
- For a join or chosen columns, use `runListQueryFrom(db, NoteListQuery, input, { columns, from, where })`, where `from` is the select.
- Declare the operation with `listContract({ ..., query: NoteListQuery, item: NoteSchema })`. Its input, query string and page all come from those two, so every client knows each sort and filter. `lists.integration.test.ts` calls every list and fails when a handler drops the caller's input.
- Sort and filter names are the table's columns. Any other name, such as a joined column, does not compile until `columns` says which column it is.
- `Filter.nullable` finds rows with or without a value, such as unread notifications: `{ readAt: { isNull: true } }`.
- Oxlint (`agent-kit/enforce-drizzle-list-query`) rejects `.offset()` in a domain service.

To read a list, here 50 open rows by title:

| From | Input |
| --- | --- |
| HTTP | `?limit=50&sortBy=title&sortOrder=asc&filter.status.eq=open` |
| Typed client | `query: { limit: 50, sortBy: "title", sortOrder: "asc", filters: { status: { eq: "open" } } }` |
| CLI | `--limit 50 --sort-by title --sort-order asc --filters '{"status":{"eq":"open"}}'` |
| MCP | The HTTP names as arguments: `{ "limit": 50, "sortBy": "title", "sortOrder": "asc", "filter.status.eq": "open" }` |

- Send the same input with `cursor` set to `nextCursor` for the next page, or to `prevCursor` for the one before. Each is null when there is no such page.
- A cursor belongs to one list of one organization (or of one parent, such as the comments on a request), one sort and one set of filters. After changing any of them, start again without a cursor. Otherwise the API answers 400.
- Rows without a value come last in both directions, and a text search ignores case.
- Like in every other request, an unknown field is a 400. A misspelled filter never returns unfiltered rows.
- One request takes at most 50 filter values, all its filters together.
- A client that needs every row, such as the organization switcher, calls `readEveryPage`. Server code that must reach every row, such as a notice to all members, uses a query without a limit.

## Web and tests

In `apps/web`, `ResourceExplorer` and domain pages consume `AppClient` queries and commands directly in `effect/ui` with `shadcn-effect` primitives (`Table`, `Card`, `Empty`, `Alert`, `AlertDialog`, `Skeleton`). Members can read; administrators receive mutation controls backed by server-side authorization checks.

A page that shows a list leaves paging, sorting and filtering to the server:

- `ListView` in `components/shared/query-view.ts` shows one page with Previous and Next, and the loading, empty and error states.
- Keep the cursor in the page's model, and clear it whenever the search, filter or sort changes.
- Give a query with a search box `debounce: SEARCH_PAUSE`, so typing does not send a request for each key.
- Never count or add up the rows of a page. Ask for `includeTotal`, or let the server do the sum, as `getCreditAccount` does with `usedCredits`.

After changing operations, sync generated agent references with `pnpm exec tsx scripts/generate-agent-instructions.ts` and verify with `pnpm agents:check`. Run `pnpm test:frontend` without a database or dev server, and keep real database tests (`pnpm test:integration`) for constraints, isolation and authorisation.
