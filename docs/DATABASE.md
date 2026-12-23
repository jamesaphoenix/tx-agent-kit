# Database (Postgres)

Postgres owns all application tables across two logical planes:

- **Control plane (`CONTROL_DB`)**: Better Auth users/sessions/accounts/API keys/OAuth, organizations, workspaces, membership, tenant placement directory, billing subscriptions/receipts/recharge settings, and global product feedback.
- **Tenant shards (`SHARD_0`, `SHARD_1`)**: credits ledger/accounts/holds, private organization features, audit/notifications, outbox events/deliveries, email/campaigns, native jobs, and optional automations.

Keep the control database separate from tenant databases. Both shards may be the same database. Every tenant query retains an explicit `tenantId` predicate.

## Schema & Drizzle conventions

- Drizzle (`drizzle-orm@1.0.0-rc.4`) is authoritative.
- Use `drizzle-orm/node-postgres` and `drizzle-orm/effect-schema` (do not import `drizzle-orm/effect-postgres`).
- Schema factories produce native Postgres tables with boolean, timestamptz, bigint, and JSONB columns.
- Financial operations run inside serializable Postgres transactions with tenant account locks and database triggers enforcing nonnegative balances, frozen accounts, monthly caps, and immutable ledger/usage trails.

## Migrations

```sh
pnpm db:generate         # after changing a table or trigger: write the migration, then review and commit it
pnpm db:check            # fails when the schema changed without a migration (CI and pre-push run this)
```

Declare a table of the tenant shards with `tenantTable`, and a control table with `table`. Checks, indexes and foreign keys belong in the domain's `schema.ts`. Rules that Drizzle cannot describe, such as an append-only ledger, go in triggers beside it, in `src/triggers.postgres.sql`. Every domain's trigger file is picked up automatically. Test the rule in an integration test, because nothing in TypeScript will notice when a trigger is missing.

A new project starts with one `init` migration for each plane. If local data was built from an older history, reset it with `pnpm cli dev reset --yes`.

## Row-level security

A tenant query names its organization in its filter. Postgres checks that a second time, so one forgotten filter leaks nothing:

- `tenantTable` asks for a `tenantId` column and adds the policy `tenant_isolation` to the table.
- `Database`, which every service of an organization uses, gives it a connection that obeys this policy. A query without a filter finds only the organization's own rows. Writing a row of another one fails.

For each query the driver opens a transaction, sets `app.tenant_id` and the role `<login>_tenant`, runs the query and commits. It sends all of this at once, so it waits for Postgres no more often than before. Both settings end with the transaction, so this also works behind a transaction pooler.

`pnpm db:migrate` creates the role and opens the tables with a policy to it. So:

- Migrate before the new code starts, with the login the app uses. That login owns the tables.
- Without superuser rights, the login needs `CREATEROLE`. Or an administrator runs `CREATE ROLE "<login>_tenant"` and `GRANT "<login>_tenant" TO "<login>"` once.

What it does not do:

- Code that works for all organizations uses the login itself, which sees every row: a domain's `shard.ts`, the worker's sweeps, and `psql`. For one organization there, use `forTenant`.
- The control database has no such policies. Signing in, memberships and billing look across organizations by nature.
- It protects against a mistake, not against someone who can run SQL of their own: they can name another organization.

## Local development

`pnpm infra:ensure`, `pnpm worktree:create <branch>`, and `pnpm worktree setup <branch>` start a single repository-owned Docker Postgres 17 container (`tx-agent-kit-shared-<project>`) with `control_db`, `shard_0`, and `shard_1` databases, and provision a dedicated schema (`wt_<id>`) and restricted login role per Git worktree. See [worktree isolation](WORKTREES.md).

```sh
pnpm infra:ensure          # start shared Postgres, provision worktree schemas, apply migrations
pnpm db:generate           # generate Postgres migrations via drizzle-kit
pnpm db:migrate:local      # apply migrations to this worktree's isolated Postgres schemas
pnpm cli dev reset --yes   # drop this worktree's isolated Postgres schemas + personas; pnpm dev recreates them
```

## Deployed environments

For staging or production, provision Postgres databases and supply connection URLs through 1Password templates (never commit plaintext credentials):

```text
POSTGRES_CONTROL_DB_URL
POSTGRES_SHARD_0_URL
POSTGRES_SHARD_1_URL
```

Apply migrations explicitly before rolling out new container images:

```sh
OP_VAULT=<vault> op run --env-file=deploy/env/staging.env.template -- pnpm db:migrate staging
OP_VAULT=<vault> op run --env-file=deploy/env/prod.env.template -- pnpm db:migrate prod
```

The command needs the environment's name, and refuses to run with the settings of another one.

Give each environment databases of its own. A shard address that names the control database is refused, unless the two choose different schemas through `options=-c search_path=<schema>`. So is `?schema=`, which the driver ignores: two environments would share their tables. There is no fallback to `DATABASE_URL`.

## Integration testing

```sh
pnpm test:integration
```

Before the first test that needs a database, `scripts/test-postgres.ts` creates a control database and two shards and applies the migrations. After the last one it removes them. The databases are on:

- a `postgres:17-alpine` container of this run, by default (needs Docker);
- the server in `TEST_POSTGRES_ADMIN_URL`, when you set it. CI does. The user has to be allowed to create databases.

Tests never touch the databases of `pnpm dev`, and never read `DATABASE_URL` or another setting of your shell. The same databases serve `pnpm test:worker` and `pnpm vitest run <file>`.
