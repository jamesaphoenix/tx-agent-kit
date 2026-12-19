# Optional Temporal execution

Temporal is opt-in. Its service, namespace, and persistence are provisioned outside this repository. `apps/worker` runs both the Node.js Postgres outbox/maintenance loop and optional Temporal workers (`rendering` and `agent-runtime`). No Temporal server is started by setup.

| Runtime | Responsibility |
| --- | --- |
| `apps/api` | HTTP API, authentication, permissions, static SPA, and application data |
| `apps/worker` (outbox loop) | Postgres outbox event draining, credit reservation/reconciliation, maintenance sweeps, and emails |
| `apps/worker` (`rendering` / `agent-runtime`) | Optional Temporal activities on operator-managed hardware |
| `apps/worker` (dispatcher) | Durable Postgres LISTEN/NOTIFY delivery into Temporal |

## Configure

Run `pnpm run setup` or use the flags in [SETUP.md](SETUP.md). For staging/prod, configure actual endpoints and namespaces. Set TLS and `--auth api-key` or `--auth mtls` when required by your existing service. Keep credentials in 1Password, never setup flags or config JSON.

Setup generates `.env.temporal.dev`, `.env.temporal.staging`, or `.env.temporal.prod` with `op://` references only. Populate the referenced fields. The bridge secret (`NATIVE_BRIDGE_SECRET`) must have at least 32 characters.

For staging/prod Postgres, worker hosts need direct/session Postgres connections (`POSTGRES_CONTROL_DB_URL`, `POSTGRES_SHARD_0_URL`, `POSTGRES_SHARD_1_URL`) so `LISTEN`/`NOTIFY` works reliably. Local development uses managed worktree schemas and the shared connection resolver; run `pnpm infra:ensure` first. See [WORKTREES.md](WORKTREES.md).

Temporal client certificate/key fields contain PEM values; optional `TEMPORAL_SERVER_CA` contains the PEM root certificate. Inject all of them through 1Password. Namespace authentication must already be configured on the external service.

## Start and verify

Start the local stack with `op run --env-file=.env.temporal.dev -- pnpm dev` or run the worker directly with `pnpm start:worker`.

Run worker processes under a supervisor (Docker Compose / systemd) that restarts on a non-zero exit. During a Temporal outage they behave as follows:

- Startup: the dispatcher and workers connect and describe the namespace, retrying transient failures with jittered backoff (1s growing to 30s) on a 30-minute budget.
- Running worker: if the run loop ends without a requested shutdown, the worker logs an error and exits 1 instead of staying alive idle. It exits 0 only after `SIGINT`/`SIGTERM` clean shutdown.
- Exit backstop: once shutdown starts, the process exits within 60 seconds even if draining or closing the Temporal or telemetry connection hangs.
- Cleanup: every cleanup step (connection close, telemetry flush, lock release) runs even if an earlier one fails.

## Dispatch and recovery

A Postgres transaction persists the domain event, and a statement-level `AFTER INSERT` trigger emits an empty `outbox_new_event` notification on commit. The dedicated worker session `LISTEN`s before startup draining. Notifications coalesce into one drain; startup and reconnect drain missed work. A configurable recovery sweep handles missed wakeups, scheduled retries, and expired leases, and a 30-second heartbeat checks connection liveness.

Postgres claims use `FOR UPDATE SKIP LOCKED`, a unique claim token, and a bounded lease. The database transaction commits before the Temporal RPC. Workflow IDs include project/environment, tenant, and job identity, use `REJECT_DUPLICATE`, and verify the existing type and queue before accepting redelivery.

Failed Postgres deliveries retry with exponential backoff for five days measured from event creation, capped at 30 minutes with jitter (`apps/worker/src/outbox-retry.ts`). Inspect `pnpm cli native deliveries` for delivery receipts, and explicitly replay repaired events with `pnpm cli native replay --id <event-id>`.

Completion is durable before wakeup. Postgres worker activities compose the same public application/domain Effect services with direct database clients and a fresh directory-resolved tenant scope.

Cancellation persists terminal state and cancellation/completion events. Late worker success cannot revive a cancelled job.

## Add project workloads

`apps/worker/src/registry.ts` is the typed registration point. Add a job kind to the appropriate target using an async handler receiving the validated `job` identity/deadline, `input`, a cancellation `signal`, and `heartbeat`. Keep Temporal workflow code deterministic and place IO in activities. Keep large inputs/outputs in object storage and return references; job payloads/results are limited to 16 KiB.

## Tests

`pnpm test:worker` runs co-located worker and Temporal unit/native tests (`apps/worker/src/**/*.native.test.ts`). Ordinary integration tests (`pnpm test:integration`) run directly in Node against real Postgres.

References: [Postgres LISTEN](https://www.postgresql.org/docs/current/sql-listen.html), [NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html), [Temporal TypeScript Worker](https://typescript.temporal.io/api/classes/worker.Worker).
