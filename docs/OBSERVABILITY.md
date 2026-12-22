# Observability

`apps/api` and `apps/worker` export optional OpenTelemetry signals via OTLP/HTTP to a Collector running on your own hardware, independently of Temporal. The deployed default is Google Managed Prometheus, Cloud Trace and Cloud Logging. Local development needs no GCP credentials.

## Choose a backend

Humans run `pnpm run setup`. Agents use the same implementation with explicit flags:

```sh
pnpm --silent run setup --temporal no --environment staging --observability gcp --otel-endpoint https://telemetry.example.com --non-interactive --json
```

Use `--observability console` locally, `local` for the local stack, or explicit `off` for an environment without export. Temporal and observability decisions are independent. `observability.config.json` records environment choices; `AGENTS.md` and its `CLAUDE.md` symlink report them. Unset choices require a user answer. Setup prepares configuration and instructions; it does not provision accounts or services.

The CLI's `.env` templates contain only 1Password references. Populate the project vault and inject `OTEL_ACCESS_CLIENT_ID`, `OTEL_ACCESS_CLIENT_SECRET`, and `OTEL_EXPORTER_OTLP_ENDPOINT` into `apps/api` and `apps/worker` via `op run`. Never put credentials in an endpoint URL, command arguments or source control.

## Deploy the Collector on your hardware

1. Create a dedicated GCP project or select an existing project. Enable Cloud Monitoring, Cloud Trace and Cloud Logging APIs. Give the writer identity `roles/monitoring.metricWriter`, `roles/cloudtrace.agent` and `roles/logging.logWriter`. Prefer external Workload Identity Federation; an ADC credential configuration file can be mounted read-only using `GOOGLE_APPLICATION_CREDENTIALS`.
2. Deploy the OpenTelemetry Collector using `monitoring/production/otel-collector.gcp.yaml` (or `monitoring/production/otel-collector.oss.yaml` for OSS backends), mounted by `docker-compose.staging.yml` and `docker-compose.prod.yml`. Expose the collector ingress over authenticated HTTPS (or internal Compose network `http://otel-collector:4318` with `OTEL_ALLOW_INSECURE_INTERNAL=true`). Cover `/v1/traces`, `/v1/logs` and `/v1/metrics`.
3. Store credentials in 1Password and inject `GOOGLE_CLOUD_PROJECT`, `ENVIRONMENT`, `OTEL_SERVICE_NAMESPACE`, and optional `OTEL_DOCKERSTATS_PROJECT` per host (plus `GOOGLE_APPLICATION_CREDENTIALS` when mounting an ADC or WIF credentials file). Keep ADC credentials outside this checkout and never persist injected tokens in a committed file.
4. Configure the application endpoint and secrets, deploy `apps/api` and `apps/worker`, and start Temporal workers if enabled.
5. Verify all three signals with the explicit GCP canary below. A running container or green local suite does not prove GCP ingestion.

The Collector limits memory, bounds queues and converts invocation metric deltas to cumulative series before GMP export. A serial batch stamps these event deltas with receipt times so concurrent requests cannot collide or arrive out of order in one series. The interval processor forwards the latest cumulative point per series, avoiding duplicate-series writes in a single GMP request. Histograms retain measured application duration; the receipt timestamp describes collection, not the original event time. Instance identity separates independent runtimes. Collector self-scrapes also have an explicit host identity, avoiding collisions when several collectors write to GMP. The first cumulative point gets a minimum one millisecond collection interval because GMP rejects zero-length intervals after timestamp rounding. Counter values, accumulation starts and measured histogram durations remain unchanged. Environment, region, namespace and cluster distinguish deployed series. Trace/log queues use persistent file storage. The pinned googlecloud exporter has its own retries and does not accept the generic `retry_on_failure` setting; GMP export does not promise durable delivery. Monitor Collector export failures, queue saturation, memory refusals and uptime through the Collector's private telemetry endpoint. Treat export as best effort, never as the billing audit trail.

## Application instrumentation

The HTTP boundary covers authentication, malformed input, routing and database acquisition, including failures before application dispatch. It returns validated trace context and `x-request-id`, records bounded route templates and status codes, and logs expected rejections at warning severity and infrastructure failures at error severity. Unknown paths use `unmatched`, without raw paths or query strings.

Health probes (`GET` or `HEAD` on the health operation's exact path) are deliberately untraced: they skip spans, metrics, logs and trace headers, because each observed request builds and flushes its own exporters. Uptime and load balancer monitors that probe from many regions multiply health traffic, so restrict probe regions and keep intervals modest. The health route and the untraced set derive from the operation catalog (`protocol: "health"`).

`observe` installs Effect 4 OTLP tracing, a structured logger and metric exporters for one invocation. It keeps one metric registry per configuration, and sends every metric in it, with cumulative values, at the end of each invocation. A gauge that was not updated is therefore sent again with its old value. Batches and the shutdown flush are bounded. Product success does not depend on export success. Metric attributes are operation names from the registered catalog, never tenant IDs, job IDs, user IDs, raw paths or arbitrary error text. Metrics still count unsampled invocations.

`currentTrace` and `continueTrace` preserve validated W3C `traceparent` and bounded `tracestate`. Domain events store their producer context in the same transaction as application data. Worker outbox processors and direct Postgres native metering resume that context. Retries create attempt spans under the durable producer. Approval events capture the approving invocation. Temporal signal interceptors propagate that invocation, and the resumed activity records an explicit link to the approval trace while retaining its original job parent. Do not invent a new job trace on each retry. Keep Effects inside the observed runtime: call `run(observe(program, ...))` at Effect boundaries. Wrapping a separate `run()` inside `observedCallback` loses the active Effect context; Oxlint rejects this pattern. `observedCallback` is for vendor Promise boundaries.

Native processes use the pinned Temporal OpenTelemetry plugin and its compatible OpenTelemetry 1.x SDK. Effect 4's built-in OTLP exporter does not depend on that SDK. The W3C carrier bridges them without loading two incompatible SDKs into the worker. Native spans retain only reviewed SDK identity fields and bounded activity outcomes. Status messages, exception bodies and arbitrary workflow payload attributes are removed. Approval links also expose their trace/span IDs as reviewed attributes for Cloud Trace readers that do not display links. The native SDK host logger also allowlists messages and scalar identity fields, dropping exception causes and arbitrary metadata before writing to stdout/stderr. Native SDK queues are bounded and flushed during worker shutdown. Temporal's exporter sink suppresses workflow replay emissions. The worker also exports Temporal's own `temporal_*` metrics (task slots, pollers, queue latency, workflow outcomes) to the same allowed OTLP endpoint every 15 seconds.

Log bodies omit structured input/provider payloads and raw exception causes, redact credential-like strings and cap diagnostic text. Built-in log records include the current trace/span IDs. Only annotate logs and spans with reviewed, non-secret values. Store provider request identifiers in the financial audit records rather than metric labels.

## Local verification

For an interactive local telemetry stack, start the `infra` profile in `docker-compose.yml` (backed by `monitoring/local/otel-collector/otel-collector-config.yaml`) and point `OTEL_EXPORTER_OTLP_ENDPOINT` to its published loopback port (`http://127.0.0.1:4320` by default). Stop only that project's containers when finished.

## Explicit GCP canary

After deployment, inject `GCP_PROJECT_ID` and `CANARY_API_URL` and authenticate the GCP CLI with a reader identity. Run:

```sh
pnpm observability:canary --gcp
```

This sends one public request to `/api/modules` (health probes are untraced) with a unique trace context, queries Cloud Trace and Cloud Logging for that exact trace, and verifies the `application.getModules` invocation metric in GMP. It requires both HTTP and application spans, an exact trace/span log match and a metric sample collected after the request. Queries are time-bounded to avoid empty pagination during broad log scans. It prints only the project, trace ID, bounded HTTP statuses, elapsed time and signal results. Use `CANARY_TIMEOUT_MS` (15000 to 600000, default 240000) for ingestion latency. The canary does not provision infrastructure or run paid provider work. It is deliberately separate from ordinary CI and has not been run merely because the local suite passes.

## GCP dashboard and alert templates

`monitoring/production/gcp/dashboards/*.json` and `monitoring/production/gcp/alerts/*.json` use GMP PromQL and can be applied with `monitoring/production/gcp/apply.sh` (see `monitoring/production/gcp/README.md`). The dashboards cover HTTP traffic, 5xx ratio, p95 duration, domain failures, container/host resource usage, and Collector health, export failures and queue occupancy. Durations are milliseconds. Query labels are bounded; never add tenant, job or trace IDs.

Alerts must stay silent while the product is idle, so an alert on a missing, low or old value may only read metrics that are sent on a timer (`scripts/monitoring-queries.test.ts` checks this). For the outbox that is `application_outbox_delivered_until_seconds`, which the worker sends every minute: the time up to which it has dealt with every event. It is the current time while nothing waits, and it stands still when the drain hangs or Postgres is down. `critical-outbox-dispatcher-stale` fires when it is more than ten minutes old, or missing.

Create the dashboard using `gcloud monitoring dashboards create --project PROJECT --config-from-file rendered-dashboard.json`. Create alert policies with `gcloud monitoring policies create --project PROJECT --policy-from-file rendered-alert.json`. The reader/provisioning identity needs dashboard and alert-policy permissions; the Collector writer does not. The policies have a five-minute duration and no notification channels. Attach reviewed channels explicitly for production, and verify the queries against actual ingested metrics. A successfully created policy does not prove an incident or notification was triggered. See Google's [dashboard API](https://docs.cloud.google.com/monitoring/dashboards/api-examples) and [PromQL alert API](https://docs.cloud.google.com/monitoring/promql/create-promql-alerts).

## PostHog and Sentry

Both PostHog and Sentry are built into the stack as optional, env-gated integrations that stay completely dormant locally when their keys are unset:

- **Web PostHog (`apps/web/src/lib/product-analytics.ts`)**: lazily imports `posthog-js` only when `VITE_POSTHOG_KEY` is set (default EU host `https://eu.i.posthog.com`). Session replay is gated at the SDK level (`disable_session_recording` + `startSessionRecording`/`stopSessionRecording`) so replays only run on funnel pages (`/pricing`, `/sign-up`, `/sign-in`, `/forgot-password`, `/reset-password`, `/invite/*`, `/authorize`, `/device`, `/onboarding`) and for signed-in users, never on logged-out public website/SEO pages (`/`, `/blog/*`, `/feedback`, `/roadmap`, `/changelog`, `/terms`, `/privacy`, `/unsubscribe/*`). Inputs are masked (`maskAllInputs: true`) and active replay URLs flow into the Feedback Growth Hub dialog.
- **Server PostHog (`packages/runtime/src/product-analytics.ts`)**: `captureServerEvent` posts to PostHog's HTTP `/capture/` endpoint when `POSTHOG_API_KEY` is configured and swallows transport failures.
- **Web Sentry (`apps/web/src/lib/sentry.ts`)**: lazily imports `@sentry/browser` when `VITE_SENTRY_DSN` or `VITE_SENTRY_SPOTLIGHT=true` is set, with `sendDefaultPii: false`, query-string stripping in `beforeSend`, and user ID syncing on sign-in/sign-out.
- **Server Sentry (`packages/runtime/src/sentry.ts`)**: when `SENTRY_DSN` is set, `captureServerException` sends failures via Sentry's Envelope API (or local Spotlight when `SENTRY_SPOTLIGHT=true`), redacting secrets with `redactTelemetry` and attaching the active W3C `trace_id`/`span_id`. The API reports 5xx and unhandled failures. Background work reports a failure once, after its last retry, as listed below.

### Background failures in Sentry

| Error type | What happened |
| --- | --- |
| `WorkerStepFailed` | A step the worker repeats failed five runs in a row. The `step` tag names it, such as `sendPendingEmails` or `drainPendingEvents`. It is reported again only after it has worked in between |
| `EventDeliveryFailed` | An outbox event failed for five days and will not be tried again. The `event` tag names its type |
| `EmailExpired` | Email stayed unsent for 23 hours and was dropped |
| `NativeJobFailed` | A Temporal job failed its last attempt |
| `NativeJobUnfinished` | No worker finished a ready Temporal job before its deadline |
| `NativeDeliveryFailed` | Temporal did not accept a job event for five days |
| `NativeProcessFailed` | The worker process could not start, or stopped with an error |

These reports carry fixed text, a step or target name and an error code. Never add an error message, address or tenant ID: `redactTelemetry` removes credentials, not personal data.
