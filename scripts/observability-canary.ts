import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Schema } from "effect";
import {
  TraceDocument,
  LogDocument,
  MetricDocument,
  canaryTrace,
  canaryRoute,
  canaryOperation,
  correlatedLogs,
  freshMetrics,
} from "./observability-canary-lib";
async function main() {
  if (!process.argv.includes("--gcp"))
    throw new Error("Use --gcp with GCP_PROJECT_ID and CANARY_API_URL");
  const project = process.env.GCP_PROJECT_ID,
    api = process.env.CANARY_API_URL;
  const timeout = Number(process.env.CANARY_TIMEOUT_MS ?? 240000);
  if (
    !project ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
    !api ||
    !Number.isSafeInteger(timeout) ||
    timeout < 15000 ||
    timeout > 600000
  )
    throw new Error(
      "Provide a valid project, HTTPS API origin and bounded CANARY_TIMEOUT_MS",
    );
  const origin = new URL(api);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash
  )
    throw new Error(
      "Provide an HTTPS API origin without credentials or query parameters",
    );
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const started = Date.now();
  const response = await fetch(new URL(canaryRoute, origin), {
    headers: { traceparent: `00-${traceId}-1234567890abcdef-01` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || response.headers.get("x-request-id") !== traceId)
    throw new Error(`Canary HTTP/correlation failed (${response.status})`);
  await response.body?.cancel();
  const token = (
    await promisify(execFile)("gcloud", [
      "auth",
      "print-access-token",
      `--project=${project}`,
      `--billing-project=${project}`,
    ])
  ).stdout.trim();
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const checks = { trace: false, logs: false, metrics: false };
  const statuses: Partial<Record<keyof typeof checks, number>> = {};
  const tracePath = `projects/${project}/traces/${traceId}`;
  let attempts = 0;
  while (Date.now() - started < timeout) {
    attempts++;
    try {
      const result = await fetch(
        `https://cloudtrace.googleapis.com/v1/${tracePath}`,
        { headers, signal: AbortSignal.timeout(10000) },
      );
      statuses.trace = result.status;
      const trace = result.ok
        ? Schema.decodeUnknownSync(TraceDocument)(await result.json())
        : { spans: [] };
      checks.trace = result.ok && canaryTrace(trace);
      const service = trace.spans?.find((span) => span.name === "http.request")
        ?.labels?.["service.name"];
      const logs = await fetch(
        "https://logging.googleapis.com/v2/entries:list",
        {
          method: "POST",
          headers,
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            resourceNames: [`projects/${project}`],
            filter: `trace="${tracePath}" AND timestamp>="${new Date(started - 1000).toISOString()}"`,
            orderBy: "timestamp desc",
            pageSize: 100,
          }),
        },
      );
      statuses.logs = logs.status;
      checks.logs =
        logs.ok &&
        correlatedLogs(
          Schema.decodeUnknownSync(LogDocument)(await logs.json()),
          trace,
          tracePath,
        );
      if (service) {
        const query = `max(timestamp(application_invocations_total{operation="${canaryOperation}",job=${JSON.stringify(service)}} > 0))`;
        const metrics = await fetch(
          `https://monitoring.googleapis.com/v1/projects/${project}/location/global/prometheus/api/v1/query?query=${encodeURIComponent(query)}`,
          { headers, signal: AbortSignal.timeout(10000) },
        );
        statuses.metrics = metrics.status;
        checks.metrics =
          metrics.ok &&
          freshMetrics(
            Schema.decodeUnknownSync(MetricDocument)(await metrics.json()),
            started / 1000,
          );
      }
      if (Object.values(checks).every(Boolean)) break;
    } catch {
      // Report bounded status evidence; never print credentialed requests or provider bodies.
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  console.log(
    JSON.stringify({
      project,
      traceId,
      checks,
      statuses,
      attempts,
      elapsedMs: Date.now() - started,
    }),
  );
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
}
main().catch((error: Error) => {
  console.error(
    error.message.startsWith("Canary") ||
      error.message.startsWith("Provide") ||
      error.message.startsWith("Use --gcp")
      ? error.message
      : "Canary failed: check GCP credentials and connectivity",
  );
  process.exitCode = 1;
});
