// Where outbox events go. The worker delivers them all the time, and `jobs drain` does it once for
// one organization. Every type of event has one consumer: the worker itself, or Temporal.
import { deliverEvents, type OutboxEvent } from "@domains/outbox";
import {
  captureServerException,
  failure,
  observe,
  type DatabaseBinding,
  type DomainError,
  type EdgeEnv,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { withTenantLayer } from "../platform/context";
import { announceEvent, supportedEvents } from "./event-jobs";
import {
  NativeDispatchServices,
  loadNativeDispatchScoped,
  prepareNativeJob,
  settleNativeJob,
  temporalEvents,
  type NativeDispatch,
} from "./native-jobs";

/** Events the worker handles itself. */
export const workerEvents: readonly string[] = [
  ...supportedEvents,
  "native.job.created",
  "native.completed",
];

const jobOf = (event: OutboxEvent) =>
  typeof event.payload.jobId === "string"
    ? Effect.succeed(event.payload.jobId)
    : Effect.fail(failure("invalid", "The event names no job"));

const handleEvent = (env: EdgeEnv, event: OutboxEvent) => {
  switch (event.type) {
    case "native.job.created":
      return Effect.flatMap(jobOf(event), (jobId) =>
        prepareNativeJob(env, event.tenantId, jobId),
      );
    case "native.completed":
      return Effect.flatMap(jobOf(event), (jobId) =>
        settleNativeJob(env, event.tenantId, jobId),
      );
    default:
      return announceEvent(env, event);
  }
};

const reportFailure =
  (env: EdgeEnv) => (event: OutboxEvent, error: DomainError, gaveUp: boolean) =>
    Effect.gen(function* () {
      yield* Effect.logWarning("An outbox event failed").pipe(
        Effect.annotateLogs({
          eventId: event.id,
          eventType: event.type,
          tenantId: event.tenantId,
          attempts: event.attempts,
          gaveUp,
          "error.code": error.code,
        }),
      );
      if (gaveUp)
        yield* Effect.promise(() =>
          captureServerException(env, {
            errorType: "EventDeliveryFailed",
            message:
              "An outbox event failed for five days and will not be tried again",
            tags: { event: event.type, code: error.code },
          }),
        );
    });

/** Handles the events waiting for the worker, one at a time and the oldest first. */
export const deliverWorkerEvents = (
  env: EdgeEnv,
  database: DatabaseBinding,
  tenantId?: string,
) =>
  deliverEvents(database, {
    consumer: "worker",
    types: workerEvents,
    ...(tenantId === undefined ? {} : { tenantId }),
    atOnce: 1,
    handle: (event) =>
      observe(
        Effect.asVoid(handleEvent(env, event)),
        "worker.event",
        env,
        event.traceContext,
      ),
    onFailure: reportFailure(env),
  });

/** Hands waiting job events to Temporal: `dispatch` starts, resumes or cancels the workflow. */
export const deliverTemporalEvents = (
  env: EdgeEnv,
  database: DatabaseBinding,
  dispatch: (
    message: NativeMessage,
    dispatch: NativeDispatch,
  ) => Effect.Effect<void, DomainError>,
) =>
  deliverEvents(database, {
    consumer: "temporal",
    types: temporalEvents,
    atOnce: 10,
    handle: (event) =>
      withTenantLayer(
        env,
        event.tenantId,
        NativeDispatchServices,
        (placement, home) =>
          Effect.gen(function* () {
            if (home !== database)
              return yield* failure(
                "conflict",
                "The organization has moved to another database",
              );
            const message = {
              eventId: event.id,
              tenantId: event.tenantId,
              databaseId: placement.databaseId,
            };
            yield* dispatch(
              message,
              yield* loadNativeDispatchScoped(message, placement),
            );
          }),
      ),
    onFailure: reportFailure(env),
  });
