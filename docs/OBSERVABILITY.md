# Observability

`apps/api` and `apps/worker` export optional OpenTelemetry signals via OTLP/HTTP to a Collector running on your own hardware, independently of Temporal. The deployed default is Google Managed Prometheus, Cloud Trace and Cloud Logging. Local development needs no GCP credentials.

## Choose a backend

Each environment has one of these. Choose with `pnpm run setup`, as [SETUP](SETUP.md) describes. Setup only saves the choice: it creates no accounts and starts no services.

| Choice | For | Where telemetry goes |
| --- | --- | --- |
| `console` | local | The output of `pnpm dev` |
| `local` | local | Prometheus, Jaeger and Loki on this machine. See [Local verification](#local-verification) |
| `gcp` | staging, prod | Google Cloud, through a Collector on your own hardware |
| `off` | any | Nowhere |

The process sends telemetry when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. In `deploy/env/*.env.template` it points at the Collector that `docker-compose.deploy.yml` starts beside the API. For a Collector behind Cloudflare Access, also set `OTEL_ACCESS_CLIENT_ID` and `OTEL_ACCESS_CLIENT_SECRET` from 1Password. Never put credentials in the endpoint's address, a command or git.

## Deploy the Collector on your hardware

1. Create a dedicated GCP project or select an existing project. Enable Cloud Monitoring, Cloud Trace and Cloud Logging APIs. Give the writer identity `roles/monitoring.metricWriter`, `roles/cloudtrace.agent` and `roles/logging.logWriter`. Prefer external Workload Identity Federation; an ADC credential configuration file can be mounted read-only using `GOOGLE_APPLICATION_CREDENTIALS`.
2. Deploy the OpenTelemetry Collector using `monitoring/production/otel-collector.gcp.yaml` (or `monitoring/production/otel-collector.oss.yaml` for OSS backends), mounted by `docker-compose.deploy.yml`. It uses the first, unless the shell that runs `docker compose` sets `OTEL_COLLECTOR_BACKEND=oss`. Expose the collector ingress over authenticated HTTPS (or internal Compose network `http://otel-collector:4318` with `OTEL_ALLOW_INSECURE_INTERNAL=true`). Cover `/v1/traces`, `/v1/logs` and `/v1/metrics`.
3. Store credentials in 1Password and inject `GOOGLE_CLOUD_PROJECT`, `ENVIRONMENT`, and `OTEL_SERVICE_NAMESPACE` (plus `GOOGLE_APPLICATION_CREDENTIALS` when mounting an ADC or WIF credentials file). Keep ADC credentials outside this checkout and never persist injected tokens in a committed file. The compose file reads two folders from the shell: it mounts `OTEL_COLLECTOR_GCP_CREDENTIALS_DIR` as `/var/secrets/google`, and `OTEL_COLLECTOR_GCLOUD_CONFIG_DIR` as gcloud's own folder. Without credentials the Collector keeps restarting, and the API and the worker run without telemetry.
4. Configure the application endpoint and secrets, deploy `apps/api` and `apps/worker`, and start Temporal workers if enabled.
5. Verify all three signals with the explicit GCP canary below. A running container or green local suite does not prove GCP ingestion.

The Collector limits memory and batches traces and logs. It passes each metric export on as it is, because Google Managed Prometheus rejects a request that holds two points of one series. The API and the worker send running totals under a `service.instance.id` of their own, so a restart begins a new series. The `resource` processor sets the region, cluster and namespace that Managed Prometheus needs outside Google Cloud. Monitor Collector export failures, memory refusals and uptime through the Collector's private telemetry endpoint. Treat export as best effort, never as the billing audit trail.

## Application instrumentation

The HTTP boundary covers authentication, malformed input, routing and database acquisition, including failures before application dispatch. It returns validated trace context and `x-request-id`, records bounded route templates and status codes, and logs expected rejections at warning severity and infrastructure failures at error severity. Unknown paths use `unmatched`, without raw paths or query strings.

Health probes (`GET` or `HEAD` on the health operation's exact path) are deliberately untraced: they skip spans, metrics, logs and trace headers, so that frequent probes do not bury real requests. Restrict probe regions and keep intervals modest. The health route and the untraced set derive from the operation catalog (`protocol: "health"`).

`observe` adds a trace and metrics to one operation. The exporters live as long as the process and work in the background: traces and logs leave every 5 seconds, metrics every 30 seconds as running totals. No operation waits for them, so a slow or missing Collector never delays an answer. A gauge that was not updated is sent again with its old value. When a process stops, `closeTelemetry` sends what is left and gives up after 3 seconds. `runProcess` calls it for the API and the worker. Product success does not depend on export success. Metric attributes are operation names from the registered catalog, never tenant IDs, job IDs, user IDs, raw paths or arbitrary error text. The request ID of a provider belongs in the financial audit records. Metrics still count unsampled invocations.

`currentTrace` and `continueTrace` preserve validated W3C `traceparent` and bounded `tracestate`. Domain events store their producer context in the same transaction as application data. Worker outbox processors and direct Postgres native metering resume that context. Retries create attempt spans under the durable producer. Approval events capture the approving invocation. Temporal signal interceptors propagate that invocation, and the resumed activity records an explicit link to the approval trace while retaining its original job parent. Do not invent a new job trace on each retry. Keep Effects inside the observed runtime: call `run(observe(program, ...))` at Effect boundaries. Wrapping a separate `run()` inside `observedCallback` loses the active Effect context; Oxlint rejects this pattern. `observedCallback` is for vendor Promise boundaries.

Native processes use the pinned Temporal OpenTelemetry plugin and its compatible OpenTelemetry 1.x SDK. Effect 4's built-in OTLP exporter does not depend on that SDK. The W3C carrier bridges them without loading two incompatible SDKs into the worker. Native spans retain only reviewed SDK identity fields and bounded activity outcomes. A failed one says why, like every other span. Workflow payloads are removed. Approval links also expose their trace/span IDs as reviewed attributes for Cloud Trace readers that do not display links. What the SDK logs goes to our log, with its error and a fixed list of identity fields. Native SDK queues are bounded and flushed during worker shutdown. Temporal's exporter sink suppresses workflow replay emissions. The worker also exports Temporal's own `temporal_*` metrics (task slots, pollers, queue latency, workflow outcomes) to the same allowed OTLP endpoint every 15 seconds.

A failed span has the whole reason, and the span of a Drizzle query has its SQL with placeholders instead of values. Raw statements and batches have no SQL in the trace; the log names the line that ran them. Spans keep no other text: `safe-tracer.ts` lists their attributes.

## Errors

Every failure is visible, with everything that caused it.

- **Keep the cause.** `attempt(() => …)` and `failure(code, message, cause)` keep the original error, such as the one from the database with its code. Name the error that you expect (`catchTag`, `catchIf`, a check of its code), and pass on or log every other one. [Lint](../packages/tooling/lint/README.md) refuses code that hides one.
- **Log a failure once, where it ends**: the HTTP boundary, a background step, an email or a job. The line has the whole chain of causes, the line of code that made the call, the trace ID, and annotations such as the tenant ID. `observe` itself logs nothing.
- **An error in the log is an alert in Sentry, a warning is not.** Log a warning while something tries again, and an error once a person has to look. In the web app, an error in the log counts as a crash.
- **A handler answers what the caller did wrong, and throws what we did wrong.** `observeHttp` turns that error into a 503, a line in the log and an alert. The caller only reads "The service is temporarily unavailable. Please try again."
- **The text of an error reaches the log, Sentry and the trace**, so never put in it what a person typed. `safe-errors.ts` masks what other code puts in: the values of a query, credentials, email addresses, and input that the database or `JSON.parse` could not read. It does not look at annotations, so those hold only IDs and names of ours.

A failure in the log of staging or prod, shortened. On your own machine it is written for reading instead:

```json
{
  "severity": "ERROR",
  "message": "HTTP request failed",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "attributes": { "http.route": "/api/organizations/:tenantId/members" },
  "error": "HttpFailure: HTTP 503 on GET … [cause]: Failed query: select … [cause]: connect ECONNREFUSED"
}
```

### What raises an alert

Sentry names an issue after the deepest cause, with the text of the log below it and the annotations as tags. Each process sends the same failure at most once a minute. The log has them all.

| In the log | What happened |
| --- | --- |
| `HTTP request failed` | The API answered with a 5xx |
| `A Stripe event was refused. Is STRIPE_WEBHOOK_SECRET right?` | The signature of a Stripe event did not match |
| `A background step failed five times in a row` | The `step` tag names it, such as `sendPendingEmails` or `deliverWorkerEvents`. It alerts again only after it has worked in between |
| `An outbox event failed for five days and will not be tried again` | The `eventType` tag names it, such as `native.requested` for one that Temporal did not take |
| `An email could not be sent for 23 hours and was dropped` | Resend would no longer notice a second copy, so it was not tried again |
| `Resend refused an email for good` | For example because the address cannot exist |
| `A native job failed after its last retry` | The warning of each try says why |
| `No worker finished a native job before its deadline` | Check that a worker runs for the `target` in the tags |
| `The api process stopped with an error`, `The worker process …` | Also when a process does not stop within a minute |

Every other error in the log is an alert too, such as one that Better Auth (`Better Auth: …`) or Temporal's SDK logs. A failed try, a lost database connection and telemetry that could not be sent are warnings.

## Local verification

To look at telemetry on your own machine, run `docker compose up -d` and set `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4320`. Grafana on `http://localhost:3001` (admin / admin) then shows the metrics, logs and traces, with links from a log line to its trace and back. `docker compose down` stops everything.

## Explicit GCP canary

After deployment, inject `GCP_PROJECT_ID` and `CANARY_API_URL` and authenticate the GCP CLI with a reader identity. Run:

```sh
pnpm observability:canary --gcp
```

This sends one public request to `/api/modules` (health probes are untraced) with a unique trace context, queries Cloud Trace and Cloud Logging for that exact trace, and verifies the `application.getModules` invocation metric in GMP. It requires both HTTP and application spans, an exact trace/span log match and a metric sample collected after the request. Queries are time-bounded to avoid empty pagination during broad log scans. It prints the project, trace ID, HTTP statuses, elapsed time, signal results and, when it fails, what was wrong at the last try. Use `CANARY_TIMEOUT_MS` (15000 to 600000, default 240000) for ingestion latency. The canary does not provision infrastructure or run paid provider work. It is deliberately separate from ordinary CI and has not been run merely because the local suite passes.

## GCP dashboard and alert templates

`monitoring/production/gcp/dashboards/*.json` and `monitoring/production/gcp/alerts/*.json` use GMP PromQL and can be applied with `monitoring/production/gcp/apply.sh` (see `monitoring/production/gcp/README.md`). The dashboards cover HTTP traffic, 5xx ratio, p95 duration, domain failures, container/host resource usage, and Collector health, export failures and queue occupancy. Durations are milliseconds. Query labels are bounded; never add tenant, job or trace IDs.

Alerts must stay silent while the product is idle, so an alert on a missing, low or old value may only read metrics that are sent on a timer (`scripts/monitoring-queries.test.ts` checks this). For the outbox that is `application_outbox_delivered_until_seconds`, which the worker sends every minute: the time up to which it has dealt with every event. It is the current time while nothing waits, and it stands still when the drain hangs or Postgres is down. `critical-outbox-dispatcher-stale` fires when it is more than ten minutes old, or missing.

Create the dashboard using `gcloud monitoring dashboards create --project PROJECT --config-from-file rendered-dashboard.json`. Create alert policies with `gcloud monitoring policies create --project PROJECT --policy-from-file rendered-alert.json`. The reader/provisioning identity needs dashboard and alert-policy permissions; the Collector writer does not. The policies have a five-minute duration and no notification channels. Attach reviewed channels explicitly for production, and verify the queries against actual ingested metrics. A successfully created policy does not prove an incident or notification was triggered. See Google's [dashboard API](https://docs.cloud.google.com/monitoring/dashboards/api-examples) and [PromQL alert API](https://docs.cloud.google.com/monitoring/promql/create-promql-alerts).

## PostHog and Sentry

Both PostHog and Sentry are built into the stack as optional, env-gated integrations that stay completely dormant locally when their keys are unset. The web app asks the API for its settings when it starts (`/api/web-settings`), because the same build serves staging and prod. Everybody can read that answer:

- **Web PostHog (`apps/web/src/lib/product-analytics.ts`)**: lazily imports `posthog-js` only when `POSTHOG_API_KEY` is set (the project's key, which starts with `phc_`; the host is `https://eu.i.posthog.com` unless `POSTHOG_HOST` names another). Session replay is gated at the SDK level (`disable_session_recording` + `startSessionRecording`/`stopSessionRecording`) so replays only run on funnel pages (`/pricing`, `/sign-up`, `/sign-in`, `/forgot-password`, `/reset-password`, `/invite/*`, `/authorize`, `/device`, `/onboarding`) and for signed-in users, never on another public page such as `/`, `/blog/*`, `/feedback` or `/unsubscribe`. Inputs are masked (`maskAllInputs: true`) and active replay URLs flow into the Feedback Growth Hub dialog.
- **Server PostHog (`packages/runtime/src/product-analytics.ts`)**: `captureServerEvent` posts to PostHog's HTTP `/capture/` endpoint when `POSTHOG_API_KEY` is configured. An event that does not arrive is a warning in the log.
- **Web Sentry (`apps/web/src/lib/sentry.ts`)**: lazily imports `@sentry/browser` when `WEB_SENTRY_DSN` or `SENTRY_SPOTLIGHT=true` is set, with no personal data (`dataCollection`), no query in any address (`beforeBreadcrumb`, `beforeSend`), and user ID syncing on sign-in/sign-out. Effect UI only logs a component that crashes and leaves its place empty, so `apps/web/src/app/crashes.ts` shows a notice and reports the crash as an uncaught error of the page.
- **Server Sentry (`packages/runtime/src/sentry.ts`)**: when `SENTRY_DSN` is set, every error in the log goes to Sentry's Envelope API too (and to a local Spotlight when `SENTRY_SPOTLIGHT=true`), with its trace ID. See [What raises an alert](#what-raises-an-alert).

**Secrets in page addresses.** A reset link, an unsubscribe link and an OAuth request carry a secret in the page's address, and both browser SDKs read that address by themselves. So PostHog masks the value of every `search` parameter in `apps/web/src/lib/routes.ts` (and of ad click IDs), Sentry gets addresses without their query, and `index.html` limits the referrer to the origin. A new route is covered as long as its secret is in `search` and not in the path.
