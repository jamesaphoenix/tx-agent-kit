# Temporal (optional)

A project can run long jobs, such as rendering and agent runs, on Temporal. You provide the Temporal service and its namespace: nothing in this repository starts one. Without Temporal the API refuses these jobs, and everything else works the same.

`apps/worker` is one process. It delivers events, sends emails and runs the sweeps. With `TEMPORAL_ENABLED=true` it also hands job events to Temporal and runs the jobs of both targets, `rendering` and `agent-runtime`.

## Switch it on

Run `pnpm run setup --temporal yes`. `pnpm dev` then enables it for the worker, which looks for Temporal at `127.0.0.1:7233` in the namespace `default`. `temporal server start-dev` starts one there.

For staging and prod, set `TEMPORAL_ENABLED=true` in `deploy/env/<environment>.env.template` and uncomment what your service needs:

| Variable | Meaning |
| --- | --- |
| `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE` | Where to connect. Required outside local |
| `TEMPORAL_AUTH` | `none`, `api-key` with `TEMPORAL_API_KEY`, or `mtls` with `TEMPORAL_CLIENT_CERT` and `TEMPORAL_CLIENT_KEY` as PEM |
| `TEMPORAL_TLS` | `true` by default, and `false` for local |
| `TEMPORAL_SERVER_CA` | The PEM root certificate of a server that has a private one |
| `TEMPORAL_QUEUE_PREFIX` | Starts the name of every queue and workflow, so environments can share a namespace. By default the project slug with the environment, or with the worktree for local |

Keep the credentials in 1Password. `pnpm run setup doctor --environment staging` says what is missing. See [SETUP](SETUP.md#check-an-environment).

## How a job runs

1. The API saves the job and an event about it in one transaction.
2. The worker reserves the credits and marks the job ready. That adds the event `native.requested`.
3. The worker starts the job's workflow. Its ID contains the organization and the job, and Temporal accepts it only once, so an event that arrives twice starts nothing twice.
4. The workflow calls your handler as an activity, and saves the result. That adds the event `native.completed`.
5. The worker settles the credits.

Cancelling a job is final: a result that arrives later does not bring it back. A job that is still open after its deadline is ended by the sweep, which also gives its credits back.

Events wait in the [outbox](ARCHITECTURE.md#jobs-and-email). Postgres tells the worker about a new one with `LISTEN` and `NOTIFY`, and the worker also looks every minute, so a missed notice costs a minute at most. `LISTEN` needs a direct or session address of Postgres, not a transaction pooler.

## When Temporal is down

- **At the start,** the worker keeps trying to connect for half an hour. Then it ends with an error, which Sentry hears of, and Docker starts it again. Emails, sweeps and all other events go on in the meantime.
- **While it runs,** job events wait. A failed one is tried again for five days, at most half an hour apart (`packages/domains/outbox/src/retry.ts`), and is then reported to Sentry.
- `pnpm cli native deliveries` lists the events, how often each was tried and when the next try is. `pnpm cli native replay --id <event-id>` sends one again.

## Add a job

Register a handler for its kind in `apps/worker/src/registry.ts`, under the target it runs on. It receives the `job`, its `input`, a `signal` that says when to stop, `heartbeat`, and helpers for checkpoints and [paid calls](METERED-JOBS.md). Input and result are limited to 16 KiB: keep large files in object storage and pass a reference.

Do the work in the handler. `workflows.ts` runs inside Temporal, which replays it, so it must not read a clock, a file or the network.

`pnpm test:worker` runs the worker against a Temporal server that the test starts itself.
