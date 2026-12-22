import { ownNativeRuntime } from "./ownership";
import { nativeLogger } from "./logger";
import { NativeConnection, Worker, Runtime } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import { nativeConfiguration, taskQueue } from "./config";
import { activities } from "./activities";
import { reportFailedExit } from "./sentry";
import { closeNativeDatabasePools } from "./data";
import {
  exitAfterCleanup,
  exitBackstop,
  exitCodeOfStartup,
  isTransientTemporalError,
  nativeProcessLog,
  retryStartup,
  superviseWorker,
} from "./resilience";
const target = process.argv[2];
if (target !== "rendering" && target !== "agent-runtime")
  throw new Error("Choose rendering or agent-runtime");
// Reject disabled/missing setup before claiming a native process slot.
await nativeConfiguration();
const releaseOwnership = await ownNativeRuntime();
process.once("exit", () => {
  void releaseOwnership();
});
import { nativeTelemetry } from "./telemetry";
const config = await nativeConfiguration();

const telemetry = await nativeTelemetry(config.environment, target);
Runtime.install({ logger: nativeLogger(), ...telemetry.runtimeOptions });
const queue = taskQueue(config, target);
// Runtime.install owns SIGINT/SIGTERM and shuts the worker down. These extra
// listeners record that the shutdown was requested, stop startup retries and
// bound how long draining and cleanup may take.
const armExitBackstop = exitBackstop({
  exit: (code) => process.exit(code),
  log: nativeProcessLog,
});
const startup = new AbortController();
let shutdownRequested = false;
const requestShutdown = () => {
  shutdownRequested = true;
  startup.abort();
  armExitBackstop();
};
process.once("SIGINT", requestShutdown);
process.once("SIGTERM", requestShutdown);
let connection: NativeConnection | undefined;
const exitCode = await exitCodeOfStartup(
  async () => {
    // Wait out a Temporal outage in-process: connect and describe the namespace,
    // then build the worker, on one shared budget.
    const startedAtMs = Date.now();
    const connected = await retryStartup(
      async () => {
        connection ??= await NativeConnection.connect(config.connection);
        await connection.workflowService.describeNamespace({
          namespace: config.namespace,
        });
        return connection;
      },
      {
        operation: "temporal.connect",
        startedAtMs,
        signal: startup.signal,
        log: nativeProcessLog,
      },
    );
    if (config.environment === "local" && config.worktreeRoot) {
      const { atomicJson } = await import("./worktree-executions");
      const { join } = await import("node:path");
      await atomicJson(join(config.worktreeRoot, "state/temporal-used.json"), {
        prefix: config.prefix,
        address: config.address,
        namespace: config.namespace,
      });
    }
    const worker = await retryStartup(
      () =>
        Worker.create({
          connection: connected,
          plugins: telemetry.plugins,
          namespace: config.namespace,
          taskQueue: queue,
          workflowsPath: fileURLToPath(
            new URL("./workflows.ts", import.meta.url),
          ),
          activities: activities(config, target),
          maxConcurrentActivityTaskExecutions: target === "rendering" ? 2 : 4,
        }),
      {
        operation: "temporal.worker.create",
        startedAtMs,
        signal: startup.signal,
        isRetryable: isTransientTemporalError,
        log: nativeProcessLog,
      },
    );
    console.log(
      `Starting ${target} worker on ${queue} (${config.environment})`,
    );
    return superviseWorker({
      run: worker.run(),
      shutdownRequested: () => shutdownRequested,
      taskQueue: queue,
      log: nativeProcessLog,
    });
  },
  { log: nativeProcessLog, attributes: { taskQueue: queue } },
);
// Never leave a live process with nothing polling: every cleanup step runs, the
// telemetry flush is bounded, the exit is explicit, and the backstop forces it
// if a step hangs while Temporal or the collector is unreachable.
await exitAfterCleanup({
  exitCode,
  armBackstop: armExitBackstop,
  exit: (code) => process.exit(code),
  log: nativeProcessLog,
  attributes: { taskQueue: queue },
  steps: [
    reportFailedExit(config, exitCode, target),
    {
      name: "connection.close",
      run: async () => {
        await connection?.close();
      },
    },
    {
      name: "database.close",
      run: () => closeNativeDatabasePools(),
    },
    {
      name: "telemetry.shutdown",
      run: () => telemetry.shutdown(),
      flush: true,
    },
    { name: "ownership.release", run: () => releaseOwnership() },
  ],
});
