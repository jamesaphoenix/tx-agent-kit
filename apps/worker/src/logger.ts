import { DefaultLogger, type LogEntry } from "@temporalio/worker";
import { redactTelemetry } from "@tx-agent-kit/runtime";

const messages = new Set([
  "Activity failed",
  "Workflow execution failed",
  "Worker state changed",
  "Worker failed",
  "No Nexus services registered, not polling for Nexus tasks",
]);
const identity = new Set([
  "sdkComponent",
  "taskQueue",
  "namespace",
  "workflowId",
  "workflowRunId",
  "runId",
  "workflowType",
  "activityId",
  "activityType",
  "attempt",
  "state",
  "durationMs",
]);
/** SDK metadata is an external boundary. Never serialize its arbitrary error or payload objects. */
export function nativeLogRecord(entry: LogEntry) {
  return {
    severity: entry.level,
    message: messages.has(entry.message) ? entry.message : "Temporal SDK event",
    attributes: Object.fromEntries(
      Object.entries(entry.meta ?? {})
        .filter(
          ([key, value]) =>
            identity.has(key) &&
            (typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"),
        )
        .slice(0, 16)
        .map(([key, value]) => [
          key,
          typeof value === "string" ? redactTelemetry(value) : value,
        ]),
    ),
  };
}
export const nativeLogger = () =>
  new DefaultLogger("INFO", (entry) => {
    const record = nativeLogRecord(entry);
    if (record.severity === "ERROR") console.error(JSON.stringify(record));
    else if (record.severity === "WARN") console.warn(JSON.stringify(record));
    else console.info(JSON.stringify(record));
  });
