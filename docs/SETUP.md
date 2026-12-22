# Project setup

Install the dependencies, then answer two questions once per project:

```sh
pnpm install
pnpm run setup
```

Setup asks whether the project runs jobs on Temporal, and where an environment sends its telemetry. It saves the answers and prints what is left to do. It asks about `local` unless you add `--environment staging` or `--environment prod`. Cancelling changes nothing.

Agents give the answers as flags:

```sh
pnpm --silent run setup --temporal no --observability console --json
pnpm --silent run setup --environment staging --observability gcp --json
```

| Flag | Values |
| --- | --- |
| `--environment` | `local` (the default), `staging` or `prod`: which environment the telemetry answer is for |
| `--temporal` | `yes` or `no`, for the whole project. See [TEMPORAL](TEMPORAL.md) |
| `--observability` | `console`, `local` or `off` for local, and `gcp` or `off` for staging and prod. See [OBSERVABILITY](OBSERVABILITY.md) |

You can leave out an answer that was given before. With `--json`, or without a terminal, setup never asks. A missing answer then ends it with exit code 1 and an error that names the flag.

## Where the answers are

`execution.config.json` holds the answer about Temporal and `observability.config.json` the telemetry of each environment. Commit both. Setup also writes them into `AGENTS.md`, so every coding agent knows them. An agent asks you about an open question, and does not ask again once the answer is saved. `pnpm run setup status` prints them.

## Check an environment

```sh
pnpm run setup doctor
OP_VAULT=<vault> op run --env-file=deploy/env/staging.env.template -- \
  pnpm run setup doctor --environment staging --connect
```

The doctor only reads, and never prints a password. For local it checks this checkout, like `pnpm cli dev doctor`. For staging and prod it reads the settings with the same code as the API and the worker, so what passes here is what they accept. `--connect` also runs `SELECT 1` on each database.

[DEPLOYMENT](DEPLOYMENT.md) covers the rest of the way to staging and prod.
