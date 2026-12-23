# tx-agent-kit

A Node.js SaaS starter built on Effect 4.2.1 and Postgres. It ships with sign-up, organizations and workspaces, Stripe billing and credits, lifecycle emails, feedback, an admin area, Sentry and PostHog. The same operations work from the web app, the HTTP API, the command line and MCP.

## Start

You need Node.js 24, pnpm (`corepack enable`) and Docker. The 1Password CLI is only needed for staging and production secrets.

```sh
pnpm install
pnpm run setup
pnpm dev
```

Setup asks whether you want Temporal and where telemetry goes. Agents run the same setup with flags: see [setup](docs/SETUP.md).

`pnpm dev` creates the database with an owner, an admin and a member account, starts the API, the worker and the web app, and prints their addresses and where the logins are. The web app defaults to `http://localhost:3310` and the API to `http://127.0.0.1:4000`.

The CLI works without a server:

```sh
pnpm cli org list
pnpm cli dev status --json       # ports, schema, inspector address
pnpm cli dev doctor              # what is wrong with this checkout, changes nothing
pnpm cli jobs drain              # run pending jobs now
pnpm cli dev reset --yes         # delete this worktree's local data
```

Each Git worktree keeps its own data: `pnpm worktree:create feature/prototype`.

## Add a feature

```sh
pnpm scaffold:domain tasks --scope workspace --fields title:text,completed:boolean
pnpm db:generate
pnpm factories:sync
pnpm exec tsx scripts/generate-agent-instructions.ts
```

You get the table, service, API endpoints, CLI commands, MCP tools and integration tests. Write the business rules by hand. See [factories and CRUD](docs/CRUD.md).

## Check it

```sh
pnpm test                # rules, services and web pages
pnpm test:integration    # real Postgres
pnpm test:worker         # worker and Temporal
pnpm test:browser        # needs pnpm dev running
pnpm lint
pnpm type-check
pnpm agents:check        # generated references are up to date
pnpm db:check            # every table change has a migration
pnpm verify:fast         # only the packages you changed
```

## Run it

```sh
pnpm build
pnpm start:api
pnpm start:worker
pnpm start:mcp
```

See [deployment](docs/DEPLOYMENT.md) for Docker and releases.

## Read more

Start with the [architecture](docs/ARCHITECTURE.md). [AGENTS.md](AGENTS.md) has the folder layout, the coding rules and a table of every guide.
