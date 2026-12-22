import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const jsonFiles = (folder: string) =>
  readdirSync(join(root, folder))
    .filter((name) => name.endsWith(".json"))
    .map((name) => `${folder}/${name}`);

const appSources = [
  read("packages/runtime/src/telemetry.ts"),
  read("apps/api/src/middleware/telemetry.ts"),
];
const prometheusName = (name: string) => name.replaceAll(".", "_");

const counters = appSources.flatMap((source) =>
  [...source.matchAll(/Metric\.counter\(\s*"([^"]+)"/g)].map(
    (match) => `${prometheusName(match[1] ?? "")}_total`,
  ),
);
/** Each app histogram's highest finite bucket: a quantile never reads above it. */
const appHistograms = appSources.flatMap((source) =>
  [
    ...source.matchAll(
      /Metric\.histogram\(\s*"([^"]+)"[^[]*boundaries: \[([^\]]+)\]/g,
    ),
  ].map((match) => ({
    name: `${prometheusName(match[1] ?? "")}_bucket`,
    top: Math.max(...(match[2] ?? "").split(",").map(Number)),
  })),
);
/** Names and buckets as Prometheus stores them for @temporalio/worker 1.24. */
const temporalHistograms = [
  {
    name: "temporal_workflow_task_schedule_to_start_latency_milliseconds_bucket",
    top: 1_000_000,
  },
];
const histograms = [...appHistograms, ...temporalHistograms];
const exported = new Set([
  ...counters,
  ...histograms.map((histogram) => histogram.name),
  "temporal_worker_task_slots_available",
  "temporal_workflow_failed_total",
  // The Collector's docker_stats and hostmetrics receivers.
  "container_cpu_utilization_ratio",
  "container_memory_percent_ratio",
  "system_cpu_load_average_1m",
  "system_cpu_utilization_ratio",
  "system_filesystem_utilization_ratio",
  "system_memory_usage_bytes",
  "system_memory_utilization_ratio",
]);

const alertFiles = jsonFiles("monitoring/production/gcp/alerts");
const files = [
  ...alertFiles,
  ...jsonFiles("monitoring/production/gcp/dashboards"),
  ...jsonFiles("monitoring/local/grafana/dashboards"),
];
const queriesOf = (path: string) =>
  [
    ...read(path).matchAll(
      /"(?:query|prometheusQuery|expr)":\s*"((?:[^"\\]|\\.)*)"/g,
    ),
  ].map((match) =>
    (match[1] ?? "").replaceAll('\\"', '"').replaceAll("\\n", " "),
  );
/** Metric names hold an underscore; PromQL functions that do are always followed by "(". */
const metricsOf = (query: string) =>
  [
    ...query
      .replace(/"[^"]*"/g, "")
      .replace(/\{[^}]*\}|\[[^\]]*\]/g, "")
      .replace(/\b(?:by|without|on|ignoring)\s*\([^)]*\)/g, "")
      .matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b(?!\s*\()/g),
  ].map((match) => match[0]);

describe("shipped monitoring queries", () => {
  it.each(files)("%s queries only exported metrics", (path) => {
    const metrics = queriesOf(path).flatMap(metricsOf);
    expect(metrics).not.toEqual([]);
    expect(metrics.filter((metric) => !exported.has(metric))).toEqual([]);
  });

  it("local Prometheus rules query only exported application metrics", () => {
    const metrics =
      read("monitoring/local/prometheus/rules/alerts.yml").match(
        /\b(?:http_server|application|temporal|tx_agent_kit)_[a-z0-9_]+/g,
      ) ?? [];
    expect(metrics).toContain("http_server_requests_total");
    expect(
      metrics.filter(
        (metric) => metric !== "temporal_" && !exported.has(metric),
      ),
    ).toEqual([]);
  });

  it.each(alertFiles)("%s has a reachable quantile threshold", (path) => {
    for (const query of queriesOf(path))
      for (const match of query.matchAll(
        /histogram_quantile\([^>]*?\b([a-z0-9_]+_bucket)\b[^>]*>\s*(\d+)/g,
      )) {
        const histogram = histograms.find(({ name }) => name === match[1]);
        expect(histogram?.top).toBeGreaterThan(Number(match[2]));
      }
  });
});
