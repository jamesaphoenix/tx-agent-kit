# Database (Postgres)

Postgres owns all application tables across two logical planes:

- **Control plane (`CONTROL_DB`)**: Better Auth users/sessions/accounts/API keys/OAuth, organizations, workspaces, membership, tenant placement directory, billing subscriptions/receipts/recharge settings, and global product feedback.
- **Tenant shards (`SHARD_0`, `SHARD_1`)**: credits ledger/accounts/holds, private organization features, audit/notifications, outbox events/deliveries, email/campaigns, native jobs, and optional automations.

Keep the control database separate from tenant databases. Two tenant shard variables can point at separate databases or schemas as needed. Every tenant query retains an explicit `tenantId` predicate.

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

Checks, indexes and foreign keys belong in the domain's `schema.ts`. Rules that Drizzle cannot describe, such as an append-only ledger, go in triggers beside it, in `src/triggers.postgres.sql`. Every domain's trigger file is picked up automatically. Test the rule in an integration test, because nothing in TypeScript will notice when a trigger is missing.

A new project starts with one `init` migration for each plane. If local data was built from an older history, reset it with `pnpm cli dev reset --yes`.

## Local development

`pnpm infra:ensure`, `pnpm worktree:create`, and `pnpm worktree setup <branch>` start a single repository-owned Docker Postgres 17 container (`tx-agent-kit-shared-<project>`) with `control_db`, `shard_0`, and `shard_1` databases, and provision a dedicated schema (`wt_<id>`) and restricted login role per Git worktree. See [worktree isolation](WORKTREES.md).

```sh
pnpm infra:ensure          # start shared Postgres, provision worktree schemas, apply migrations
pnpm db:generate           # generate Postgres migrations via drizzle-kit
pnpm db:migrate:local      # apply migrations to this worktree's isolated Postgres schemas
pnpm cli dev reset --yes   # drop & recreate this worktree's isolated Postgres schemas + personas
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
op run --env-file=.env.staging -- pnpm db:migrate staging
op run --env-file=.env.prod -- pnpm db:migrate prod
```

`apps/api`, `apps/worker`, and `scripts/migrate.ts` require separate `POSTGRES_CONTROL_DB_URL`, `POSTGRES_SHARD_0_URL`, and `POSTGRES_SHARD_1_URL` (or `CONTROL_DATABASE_URL`, `SHARD_0_DATABASE_URL`, and `SHARD_1_DATABASE_URL` aliases) pointing to distinct Postgres databases or `options=-c search_path=<schema>` targets; single `DATABASE_URL` fallback and `?schema=` query parameters are rejected.

## Integration testing

```sh
pnpm test:integration
```

`vitest.integration.config.ts` runs pure Node.js integration tests directly against real Postgres:

- When `TEST_POSTGRES_ADMIN_URL`, `TEST_POSTGRES_URL`, or `DATABASE_URL` is set (for example, the Postgres 17 service container in GitHub Actions), it uses `@tx-agent-kit/testing/postgres` (`createIsolatedTestSchema`) to create three disposable `test_*` schemas (`control`, `shard0`, `shard1`), applies real migrations, exposes `TEST_CONTROL_DB_URL`, `TEST_SHARD_0_URL`, and `TEST_SHARD_1_URL`, and drops all three schemas in `vitest.onClose(...)`.
- When no external Postgres URL is configured, it starts an invocation-owned `postgres:17-alpine` Docker container (`scripts/test-postgres.ts`), creates `control_db`, `shard_0`, and `shard_1`, applies migrations, and tears down the container cleanly on exit.
