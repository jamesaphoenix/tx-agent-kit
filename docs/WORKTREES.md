# Isolated worktrees with shared local services

Local worktrees share one repository-owned Postgres container while keeping application data, ports, secrets, and runtime state completely isolated.

| Resource | Shared locally | Worktree-owned state |
| --- | --- | --- |
| Postgres | One repository-owned Docker container (`tx-agent-kit-shared-<project>`) with `control_db`, `shard_0`, and `shard_1` databases | Dedicated schema (`wt_<id>`) and restricted login role in each database; schema-local migration records |
| Temporal | Your externally provisioned service and configured namespace | Queues and workflow IDs that start with the worktree's ID |
| API, worker, web and DevTools MCP | Local toolchain | Ports for the API (4000+), the web app (3310+) and DevTools MCP (4774+), an `AUTH_SECRET` in `state/postgres/dev.env`, and `state/runtime.json` while `pnpm dev` runs |

The versioned identity in ignored `state/worktree.json` is reused across restarts. Its registry and shared Postgres descriptor live under the primary checkout's `state/shared/`. Do not copy ignored state between checkouts. Recreating a removed worktree allocates a new identity.

The code that creates, locks, checks and removes all of this is in `packages/local-runtime`. The CLI and `scripts/worktree` call it, so a fix there reaches both.

## Setup for humans and agents

After cloning, `pnpm install` and `pnpm dev` are enough. `pnpm infra:ensure` prepares only the database, for example before you run integration tests from an editor.

Both start or reuse this repository's shared Postgres container, create this checkout's schemas (`wt_<id>`) and role in `control_db`, `shard_0` and `shard_1`, and apply the migrations. You can interrupt them and run them again. The generated passwords stay in ignored files that only you can read, and are never printed.

The Temporal service and namespace (when enabled) must already exist externally. Setup does not start, replace, restart, or stop that service.

```sh
pnpm worktree:create feat/example
pnpm worktree list
pnpm worktree setup feat/example --json
pnpm worktree verify feat/example --json
pnpm cli dev status --json
pnpm cli dev doctor --json
```

`worktree:create` defaults to the calling checkout's exact `HEAD`. `--no-setup` creates only the checkout. If setup fails, the checkout is kept and the command to resume is printed. Managed worktrees live inside the primary checkout's `.worktrees/`, `.claude/worktrees/`, or T3 Code worktree directories. Setup installs dependencies, provisions the worktree's Postgres schemas, and seeds its own personas. `dev status` and `dev doctor` are strictly read-only.

Postgres connection search paths contain only the owned schema (`wt_<id>`). Roles cannot read another worktree's schema, and migrations and `LISTEN`/`NOTIFY` channels are schema-scoped. Local API health responses stamp `x-tx-worktree` with the worktree ID; CLI attaches only after verifying that identity matches.

## Stop and remove

```sh
pnpm worktree stop feat/example
pnpm worktree remove feat/example
pnpm worktree remove feat/example --yes
pnpm infra:stop --yes
```

`worktree stop` stops this worktree's `pnpm dev`, after checking that the process really is one and belongs to this checkout. Shared Postgres remains running. Removal requires a clean, merged checkout with its runtime stopped; running without `--yes` previews removal. Run removal from the primary checkout or another worktree.

Removal archives diagnostic artifacts (`state/commands`, `state/http-vcr`, `state/evidence`) without local credentials, drops the worktree's Postgres schemas and role, unregisters its identity, and removes the worktree and merged branch. Removal writes `state/removing.json` so no new CLI or dev process starts while Git deletes the directory.

Shared Postgres stops only through the explicit `pnpm infra:stop --yes` command. It refuses while `pnpm dev`, a CLI command or setup is running in any registered worktree. Database data is retained. The next command that needs Postgres starts it again, also after a restart of the computer. `infra:stop` never stops the externally managed Temporal service or another repository's containers.
