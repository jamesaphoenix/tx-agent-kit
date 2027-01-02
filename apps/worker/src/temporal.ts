// The Temporal side of the worker. It passes job events on to Temporal and runs the jobs' activities.
import { Client, Connection } from "@temporalio/client";
import { NativeConnection, Runtime, Worker } from "@temporalio/worker";
import {
  attempt,
  failure,
  nativeTargets,
  type AppEnv,
  type DomainError,
  type NativeTarget,
} from "@tx-agent-kit/runtime";
import { Deferred, Effect, Schedule } from "effect";
import { fileURLToPath } from "node:url";
import { activities } from "./activities";
import { taskQueue, type TemporalConfig } from "./config";
import { dispatchNative, type Dispatch } from "./dispatch";
import { temporalLogger } from "./logger";
import { nativeSpan, nativeTelemetry } from "./telemetry";

const jobsAtOnce = {
  rendering: 2,
  "agent-runtime": 4,
} satisfies Record<NativeTarget, number>;

/** After half an hour the process ends with an error, so that somebody hears of the outage. */
const patience = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("30 seconds"),
]).pipe(Schedule.jittered, Schedule.upTo({ duration: "30 minutes" }));

const logFailure = (error: DomainError) => Effect.logWarning("Temporal failed", error);

const close = (connection: Connection | NativeConnection) =>
  Effect.ignore(attempt(() => connection.close()), {
    log: "Warn",
    message: "A connection to Temporal did not close",
  });

/** Connects, however long Temporal is down. A server can accept calls before its namespaces work. */
const connect = <C extends Connection | NativeConnection>(
  open: () => Promise<C>,
  namespace: string,
) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const connection = yield* attempt(open);
      yield* attempt(() =>
        connection.workflowService.describeNamespace({ namespace }),
      ).pipe(Effect.onError(() => close(connection)));
      return connection;
    }).pipe(Effect.tapError(logFailure), Effect.retry(patience)),
    close,
    { interruptible: true },
  );

/** Runs until it is interrupted, and then waits for its activities to end. */
const runWorker = (worker: Worker): Effect.Effect<never, DomainError> =>
  Effect.suspend(() => {
    const stopped = worker.run();
    return attempt(() => stopped).pipe(
      Effect.andThen(
        Effect.fail(failure("unavailable", "The worker stopped by itself")),
      ),
      Effect.onInterrupt(() =>
        Effect.ignore(
          attempt(() => {
            worker.shutdown();
            return stopped;
          }),
          { log: "Warn", message: "A Temporal worker did not stop" },
        ),
      ),
    );
  });

const createDispatcher =
  (client: Client, prefix: TemporalConfig["prefix"]): Dispatch =>
  (message, dispatch) =>
    attempt(() =>
      nativeSpan("native.dispatch", dispatch.event.traceContext, () =>
        dispatchNative(client, { prefix }, message, dispatch),
      ),
    );

/** Completes `ready` once events can go to Temporal, and then runs until it is interrupted. */
export const runTemporal = (
  env: AppEnv,
  { connection, namespace, prefix }: TemporalConfig,
  ready: Deferred.Deferred<Dispatch>,
): Effect.Effect<never, DomainError> =>
  Effect.gen(function* () {
    const telemetry = yield* Effect.acquireRelease(
      Effect.sync(() => nativeTelemetry(env)),
      ({ shutdown }) =>
        Effect.ignore(Effect.timeout(attempt(shutdown), "5 seconds"), {
          log: "Warn",
          message: "The telemetry of Temporal did not close",
        }),
    );
    Runtime.install({
      logger: temporalLogger(Effect.runSyncWith(yield* Effect.context<never>())),
      // runWorker stops the workers.
      shutdownSignals: [],
      ...telemetry.runtimeOptions,
    });

    const client = new Client({
      connection: yield* connect(
        () => Connection.connect(connection),
        namespace,
      ),
      namespace,
      interceptors: { workflow: [telemetry.clientInterceptor] },
    });
    yield* Deferred.succeed(ready, createDispatcher(client, prefix));

    const workerConnection = yield* connect(
      () => NativeConnection.connect(connection),
      namespace,
    );
    const runTarget = (target: NativeTarget) =>
      attempt(() =>
        Worker.create({
          connection: workerConnection,
          namespace,
          taskQueue: taskQueue({ prefix }, target),
          workflowsPath: fileURLToPath(
            new URL("./workflows.ts", import.meta.url),
          ),
          activities: activities(env, target),
          maxConcurrentActivityTaskExecutions: jobsAtOnce[target],
          // Without this, Temporal cuts off running jobs, and their paid calls, at once.
          shutdownGraceTime: "50 seconds",
          plugins: telemetry.plugins,
        }),
      ).pipe(Effect.flatMap(runWorker), Effect.tapError(logFailure));
    return yield* Effect.raceAllFirst(nativeTargets.map(runTarget));
  }).pipe(Effect.scoped);
