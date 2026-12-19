# Project setup

After cloning, run `pnpm install --frozen-lockfile`, then `pnpm run setup`. The interactive wizard uses `effect/cli` `Prompt` primitives and asks for undecided Temporal and observability choices, an environment, and external connection details. Cancelling before the final answer changes no configuration.

Agents use the same implementation with explicit flags:

```sh
pnpm --silent run setup --temporal no --observability console --non-interactive --json
pnpm --silent run setup --temporal yes \
  --environment local --address localhost:7233 --namespace default \
  --tls no --auth none --observability console --non-interactive --json
```

`pnpm run setup help` lists every flag. `--json` disables prompts. Missing choices or invalid connection settings produce `{ "ok": false, "missing": [...] }` and exit 2 before configuration is changed.

Temporal's enabled/disabled/undecided choice and non-secret environment configuration live in `execution.config.json`. Per-environment telemetry choices live in `observability.config.json`. Both decisions are recorded in `AGENTS.md`, which `CLAUDE.md` symlinks to. Agents must ask the user when a decision is unset, state saved choices when planning platform work, and respect those choices until the user requests a switch.

Setup is resumable: saved choices are reused, existing environment settings become defaults, and other environments are preserved. Stop this worktree's dev runtime before changing setup.

Follow the numbered checklist printed by setup:

1. Initialize local shared Postgres and this worktree's isolated schemas with `pnpm infra:ensure`; see [WORKTREES.md](WORKTREES.md) and [DATABASE.md](DATABASE.md).
2. If Temporal is enabled, supply the externally provisioned Temporal service and follow [TEMPORAL.md](TEMPORAL.md).
3. Configure app/provider secrets through 1Password templates and follow [DEPLOYMENT.md](DEPLOYMENT.md).
4. Set up the selected telemetry mode using [OBSERVABILITY.md](OBSERVABILITY.md). Local environments support console logging or the isolated Collector stack. Staging and production use GCP through your own-hardware Collector, or explicit `off`.

`pnpm run setup doctor --environment local` is strictly read-only and returns worktree status, Postgres schema readiness, and next steps without provisioning missing resources or exposing credentials:

```sh
pnpm run setup doctor --environment local --json
```
