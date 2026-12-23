# Deployment & Docker

`tx-agent-kit` ships as a pure Node.js 24 multi-stage `Dockerfile` and Docker Compose stack (`docker-compose.deploy.yml`) built and verified by `.github/workflows/quality.yml` and `.github/workflows/release.yml`.

## Container architecture

The root `Dockerfile` produces two targets from one build:

- **`runtime`**, the default, runs the API on port 4000 (`node --import tsx apps/api/src/index.ts`). The API also serves the built web app, and answers `GET /health` with its status and commit.
- **`worker`** runs the background work: events, emails, sweeps and, when enabled, Temporal jobs (`node --import tsx apps/worker/src/index.ts`).

Both contain only the packages that the API and the worker need, and run as the user `node`.

On `SIGTERM` both finish what they are doing: the API answers its open requests, and the worker ends the steps and jobs that are running. An open request gets 55 seconds and a job gets 50. That makes a minute at most, so the compose file gives a container 70 seconds (`stop_grace_period`). Another platform needs the same. A process that was told to stop ends with exit code 0, or with 1 when something still runs after that minute.

Build locally:

```sh
docker build --target runtime --build-arg RELEASE_COMMIT="$(git rev-parse HEAD)" -t tx-agent-kit-api:local .
docker build --target worker --build-arg RELEASE_COMMIT="$(git rev-parse HEAD)" -t tx-agent-kit-worker:local .
```

`scripts/deploy/ci/check-image.sh tx-agent-kit-api:local` then runs the image against an empty throwaway Postgres: it migrates, starts the API and the worker, opens the site, signs up and stops both. CI does the same on every pull request.

## Proxies in front of the API

The API speaks plain HTTP, so something in front of it has to end HTTPS: a load balancer, a tunnel or a CDN. `TRUST_PROXY` says how many of them a request passes, which is 1 in both env templates and 0 when it is not set. Each must add the address it was called from to `X-Forwarded-For`. That is where the API finds the IP address that the [request limits](OPERATION-POLICY.md#request-limits) count by.

With a number that is too low, all visitors share one count. With one that is too high, or a way around the proxies, a visitor can make up an address and escape the limits.

## Content-addressed image inputs

`scripts/deploy/compute-image-inputs.mjs` (`image-inputs-v2`) hashes `Dockerfile`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, root build configs, `packages/db/migrations/postgres/**`, and the source files of every workspace package that a target needs, for a target (`api`, `worker`, or `all`) directly from the git tree while excluding docs and tests. This produces deterministic image tags (`img-<12hex>`) so documentation or test-only commits avoid unnecessary rebuilds. `RELEASE_COMMIT` is injected at runtime by Compose rather than mutating immutable `:img-<hash>` image tags.

## CI and release workflows (public-repo safe)

Both workflows run on GitHub-hosted `ubuntu-latest` runners with explicit job timeouts and positive-success terminal gates:

1. **`.github/workflows/quality.yml`:**
   - 3-tier verification (`pr`, `merge`, `full`) via `scripts/deploy/ci/choose-verification-tier.mjs` and `scripts/verify plan --json`.
   - Asymmetric concurrency cancels superseded PR runs without cancelling `merge`/`full` evidence runs.
   - Runs `static` (`type-check`, `lint`, `agents:check`, factory sync, `db:check`), `unit` (`pnpm test`), `mutation` (`pnpm test:mutation`), `build` (`pnpm build`, then the Docker image is built and run by `check-image.sh`), and `integration` (Postgres 17 service container running `pnpm test:integration` in Node).
   - Terminal `quality-gate` requires explicit `success` on every applicable job.

2. **`.github/workflows/release.yml`:**
   - `guard_ref` enforces `staging -> refs/heads/staging` and `prod -> refs/heads/main`.
   - `evidence` checks `scripts/deploy/ci/find-tree-evidence.mjs` for existing passing full-tier tree evidence; when missing, calls `quality.yml` with `tier: full` and `caller_found_no_evidence: true`.
   - `image_inputs` and `publish_images` compute content-addressed hashes and publish digest-pinned API and Worker images to `ghcr.io/<owner>/<repo>/{api,worker}`.
   - `deploy` runs the configured Compose rollout (`DEPLOY_COMMAND` variable when set) and verifies the served commit SHA via `scripts/deploy/verify-served-release.sh` hitting `/health`.
   - Terminal `release-gate` enforces positive success across the full chain.

## Secrets and database migrations

- Store secret templates with `op://` references only; never commit plaintext `.env` files.
- `deploy/env/staging.env.template` and `prod.env.template` list every variable. Inject the secrets at deploy time with `op run`, or with `scripts/lib/source-env.sh`, which keeps the result for 8 hours in a file only you can read.
- `docker-compose.deploy.yml` gives each value to the containers as it is, so a secret may contain any character but a line break. This needs Docker Compose 2.30 or newer.
- No workflow migrates a database. Do it before you roll out a new image, with the login the app uses, because [row-level security](DATABASE.md#row-level-security) needs it. From a checkout:

```sh
OP_VAULT=<vault> op run --env-file=deploy/env/staging.env.template -- pnpm db:migrate staging
```

`pnpm run setup doctor --environment staging --connect`, run the same way, checks the settings first. See [SETUP](SETUP.md#check-an-environment).

You can also migrate with the image itself. Fill in the template first, without the lines that are commented out, because `op inject` would look up their references too:

```sh
grep -v '^#' deploy/env/staging.env.template | OP_VAULT=<vault> op inject -f -o .env.staging
docker run --rm --env-file .env.staging <api image> ./node_modules/.bin/tsx scripts/migrate.ts staging
```

`docker-compose.deploy.yml` needs that file as well:

```sh
TARGET_ENV=staging DEPLOY_ENV_FILE=.env.staging RELEASE_COMMIT=<commit> API_IMAGE=<image> WORKER_IMAGE=<image> \
  docker compose --file docker-compose.deploy.yml up --detach
```

The release workflow prints the two images, and passes everything but `DEPLOY_ENV_FILE` to `DEPLOY_COMMAND`. Delete the file when the new version runs, because it holds every secret as plain text. Staging and prod can run on one machine: give one of them another port with `API_PORT`.

## Stripe

When you use Stripe, add a webhook endpoint for `/api/billing/webhook` on your domain, with the API version of the installed `stripe` package. Select `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.payment_failed`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`. Set `STRIPE_TOPUP_CREDITS` to the number of credits one top-up buys. The API and the worker both read it. Also turn on [Limit customers to one subscription](https://docs.stripe.com/payments/checkout/limit-subscriptions), which covers a customer who pays in two open Checkout tabs.

Local Arize Phoenix (`docker-compose.phoenix.yml`, `pnpm phoenix:up`, UI + OTLP HTTP at `http://127.0.0.1:6006`) stays local-only and is excluded from staging/production releases.
