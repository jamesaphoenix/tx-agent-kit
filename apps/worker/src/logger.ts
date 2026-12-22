import { DefaultLogger, type LogEntry } from "@temporalio/worker";
import { redactTelemetry, type Settings } from "@tx-agent-kit/runtime";
import { Logger } from "effect";

/**
 * What the worker itself prints. A deployed one prints a line of JSON with only the text and the
 * annotations of a log, because an error may quote what a user typed.
 */
export const processLogger = (environment: Settings["ENVIRONMENT"]) =>
  Logger.layer([
    environment === "local"
      ? Logger.consolePretty()
      : Logger.withLeveledConsole(
          Logger.map(
            Logger.formatStructured,
            ({ level, message, annotations }) =>
              JSON.stringify({
                severity: level,
                message: [message]
                  .flat()
                  .filter((part) => typeof part === "string")
                  .join(" "),
                attributes: annotations,
              }),
          ),
        ),
  ]);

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
