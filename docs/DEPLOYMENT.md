# Deployment & Docker

`tx-agent-kit` ships as a pure Node.js 24 multi-stage `Dockerfile` and Docker Compose stack (`docker-compose.staging.yml`, `docker-compose.prod.yml`) built and verified by `.github/workflows/quality.yml` and `.github/workflows/release.yml`.

## Container architecture

The root `Dockerfile` produces two targets from one build:

- **`runtime` (default target, API + static SPA):** executes `./node_modules/.bin/tsx apps/api/src/index.ts` directly as PID 1 on `PORT=4000`, `HOST=0.0.0.0`, serves built `apps/web/dist` assets via `ASSETS_DIR`, exposes `GET /health` (`{ "status": "ok", "commit": "<sha>", "provider": "postgres", "runtime": "node" }`), and runs as the non-root `node` user with pruned production dependencies.
- **`worker` target:** executes `./node_modules/.bin/tsx apps/worker/src/index.ts` directly as PID 1 for Postgres outbox processing, maintenance sweeps, and optional Temporal workflows.

Build locally:

```sh
docker build --target runtime --build-arg RELEASE_COMMIT="$(git rev-parse HEAD)" -t tx-agent-kit-api:local .
docker build --target worker --build-arg RELEASE_COMMIT="$(git rev-parse HEAD)" -t tx-agent-kit-worker:local .
```

## Content-addressed image inputs

`scripts/deploy/compute-image-inputs.mjs` (`image-inputs-v2`) hashes `Dockerfile`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, root build configs, `packages/db/migrations/postgres/**`, and the transitive workspace source files (including `@tx-agent-kit/db` and `@tx-agent-kit/local-runtime`) for a target (`api`, `worker`, or `all`) directly from the git tree while excluding docs and tests. This produces deterministic image tags (`img-<12hex>`) so documentation or test-only commits avoid unnecessary rebuilds. `RELEASE_COMMIT` is injected at runtime by Compose rather than mutating immutable `:img-<hash>` image tags.

## CI and release workflows (public-repo safe)

Both workflows run on GitHub-hosted `ubuntu-latest` runners with explicit job timeouts and positive-success terminal gates:

1. **`.github/workflows/quality.yml`:**
   - 3-tier verification (`pr`, `merge`, `full`) via `scripts/deploy/ci/choose-verification-tier.mjs` and `scripts/verify plan --json`.
   - Asymmetric concurrency cancels superseded PR runs without cancelling `merge`/`full` evidence runs.
   - Runs `static` (`type-check`, `lint`, `agents:check`, factory sync, `db:check`), `unit` (`pnpm test`), `mutation` (`pnpm test:mutation`), `build` (`pnpm build` + Docker build check), and `integration` (Postgres 17 service container running `pnpm test:integration` in Node).
   - Terminal `quality-gate` requires explicit `success` on every applicable job.

2. **`.github/workflows/release.yml`:**
   - `guard_ref` enforces `staging -> refs/heads/staging` and `prod -> refs/heads/main`.
   - `evidence` checks `scripts/deploy/ci/find-tree-evidence.mjs` for existing passing full-tier tree evidence; when missing, calls `quality.yml` with `tier: full` and `caller_found_no_evidence: true`.
   - `image_inputs` and `publish_images` compute content-addressed hashes and publish digest-pinned API and Worker images to `ghcr.io/<owner>/<repo>/{api,worker}`.
   - `deploy` runs the configured Compose rollout (`DEPLOY_COMMAND` variable when set) and verifies the served commit SHA via `scripts/deploy/verify-served-release.sh` hitting `/health`.
   - Terminal `release-gate` enforces positive success across the full chain.

## Secrets and database migrations

- Store secret templates with `op://` references only; never commit plaintext `.env` files.
- Use `scripts/lib/source-env.sh` (with 8-hour mode-600 cache under `~/.cache/txak-node-env`) or `op run` to inject secrets at deploy time.
- Apply Postgres migrations before rolling out new images:

```sh
op run --env-file=.env.staging -- pnpm db:migrate staging
op run --env-file=.env.prod -- pnpm db:migrate prod
```

## Stripe

When you use Stripe, add a webhook endpoint for `/api/billing/webhook` on your domain, with the API version of the installed `stripe` package. Select `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.payment_failed`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`. Set `STRIPE_TOPUP_CREDITS` to the number of credits one top-up buys. The API and the worker both read it. Also turn on [Limit customers to one subscription](https://docs.stripe.com/payments/checkout/limit-subscriptions), which covers a customer who pays in two open Checkout tabs.

Local Arize Phoenix (`docker-compose.phoenix.yml`, `pnpm phoenix:up`, UI + OTLP HTTP at `http://127.0.0.1:6006`) stays local-only and is excluded from staging/production releases.
