import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { errorText } from "@tx-agent-kit/runtime";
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

interface CanaryConfig {
  readonly project: string;
  readonly origin: URL;
  readonly timeout: number;
}

interface CanaryChecks {
  readonly trace: boolean;
  readonly logs: boolean;
  readonly metrics: boolean;
}

type CanaryStatuses = Partial<Record<keyof CanaryChecks, number>>;

function parseCanaryConfig(): CanaryConfig {
  if (!process.argv.includes("--gcp")) {
    throw new Error("Use --gcp with GCP_PROJECT_ID and CANARY_API_URL");
  }
  const project = process.env.GCP_PROJECT_ID;
  const api = process.env.CANARY_API_URL;
  const timeout = Number(process.env.CANARY_TIMEOUT_MS ?? 240000);
  if (
    !project ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
    !api ||
    !Number.isSafeInteger(timeout) ||
    timeout < 15000 ||
    timeout > 600000
  ) {
    throw new Error(
      "Provide a valid project, HTTPS API origin and bounded CANARY_TIMEOUT_MS",
    );
  }
  const origin = new URL(api);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      "Provide an HTTPS API origin without credentials or query parameters",
    );
  }
  return { project, origin, timeout };
}

async function triggerCanaryRequest(origin: URL, traceId: string): Promise<void> {
  const response = await fetch(new URL(canaryRoute, origin), {
    headers: { traceparent: `00-${traceId}-1234567890abcdef-01` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || response.headers.get("x-request-id") !== traceId) {
    throw new Error(`Canary HTTP/correlation failed (${response.status})`);
  }
  await response.body?.cancel();
}

async function getGcloudAccessToken(project: string): Promise<string> {
  const { stdout } = await promisify(execFile)("gcloud", [
    "auth",
    "print-access-token",
    `--project=${project}`,
    `--billing-project=${project}`,
  ]);
  return stdout.trim();
}

async function checkMetricsOnce(
  project: string,
  service: string,
  started: number,
  headers: Readonly<Record<string, string>>,
): Promise<{ readonly status: number; readonly ok: boolean }> {
  const query = `max(timestamp(application_invocations_total{operation="${canaryOperation}",job=${JSON.stringify(service)}} > 0))`;
  const metrics = await fetch(
    `https://monitoring.googleapis.com/v1/projects/${project}/location/global/prometheus/api/v1/query?query=${encodeURIComponent(query)}`,
    { headers, signal: AbortSignal.timeout(10000) },
  );
  const ok =
    metrics.ok &&
    freshMetrics(
      Schema.decodeUnknownSync(MetricDocument)(await metrics.json()),
      started / 1000,
    );
  return { status: metrics.status, ok };
}

async function pollCanaryOnce(params: {
  readonly project: string;
  readonly tracePath: string;
  readonly started: number;
  readonly headers: Readonly<Record<string, string>>;
}): Promise<{ readonly checks: CanaryChecks; readonly statuses: CanaryStatuses }> {
  const { project, tracePath, started, headers } = params;
  const result = await fetch(
    `https://cloudtrace.googleapis.com/v1/${tracePath}`,
    { headers, signal: AbortSignal.timeout(10000) },
  );
  const trace = result.ok
    ? Schema.decodeUnknownSync(TraceDocument)(await result.json())
    : { spans: [] };
  const traceOk = result.ok && canaryTrace(trace);
  const service = trace.spans?.find((span) => span.name === "http.request")
    ?.labels?.["service.name"];

  const logs = await fetch("https://logging.googleapis.com/v2/entries:list", {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      resourceNames: [`projects/${project}`],
      filter: `trace="${tracePath}" AND timestamp>="${new Date(started - 1000).toISOString()}"`,
      orderBy: "timestamp desc",
      pageSize: 100,
    }),
  });
  const logsOk =
    logs.ok &&
    correlatedLogs(
      Schema.decodeUnknownSync(LogDocument)(await logs.json()),
      trace,
      tracePath,
    );

  const metricsOutcome = service
    ? await checkMetricsOnce(project, service, started, headers)
    : undefined;

  return {
    checks: {
      trace: traceOk,
      logs: logsOk,
      metrics: metricsOutcome?.ok ?? false,
    },
    statuses: {
      trace: result.status,
      logs: logs.status,
      ...(metricsOutcome ? { metrics: metricsOutcome.status } : {}),
    },
  };
}

async function main() {
  const { project, origin, timeout } = parseCanaryConfig();
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const started = Date.now();
  await triggerCanaryRequest(origin, traceId);

  const token = await getGcloudAccessToken(project);
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const tracePath = `projects/${project}/traces/${traceId}`;

  let checks: CanaryChecks = { trace: false, logs: false, metrics: false };
  let statuses: CanaryStatuses = {};
  let attempts = 0;
  let problem: string | undefined;

  while (Date.now() - started < timeout) {
    attempts++;
    problem = undefined;
    try {
      const poll = await pollCanaryOnce({ project, tracePath, started, headers });
      checks = poll.checks;
      statuses = { ...statuses, ...poll.statuses };
      if (Object.values(checks).every(Boolean)) break;
    } catch (error) {
      problem = errorText(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  console.log(
    JSON.stringify({
      project,
      traceId,
      checks,
      statuses,
      problem,
      attempts,
      elapsedMs: Date.now() - started,
    }),
  );
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
}

main().catch((error: Error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
