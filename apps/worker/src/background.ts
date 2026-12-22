// The work that repeats: handing out events, sending emails and the sweeps. Every database has its
// own loops, so a slow or broken one does not hold up the others.
import {
  deliverTemporalEvents,
  deliverWorkerEvents,
  listenForEvents,
  pruneTransientRecords,
  recordOutboxProgress,
  releaseExpiredReservations,
  sendPendingEmails,
  sweepAutomations,
  sweepCampaigns,
  sweepOverdueNativeJobs,
  sweepRecharge,
} from "@tx-agent-kit/application";
import {
  observe,
  shardBindings,
  type AppEnv,
  type DatabaseBinding,
} from "@tx-agent-kit/runtime";
import { Effect, Queue } from "effect";
import type { Dispatch } from "./dispatch";
import { every, onWakeOrEvery, repeatedSteps } from "./loops";

/** Two shards can share a database, as they may in development. It then gets one set of loops. */
const shardsByDatabase = (env: AppEnv) => {
  const databases = new Map<DatabaseBinding, string[]>();
  for (const [shard, database] of Object.entries(shardBindings(env)))
    databases.set(database, [...(databases.get(database) ?? []), shard]);
  return databases;
};

/** A wake-up that comes during a run is kept, and more than one is the same as one. */
const wakeUps = Queue.sliding<void>(1);

const runDatabase = (
  env: AppEnv,
  database: DatabaseBinding,
  shards: readonly string[],
  dispatch?: Effect.Effect<Dispatch>,
) =>
  Effect.gen(function* () {
    const events = yield* wakeUps;
    const temporalEvents = yield* wakeUps;
    const emails = yield* wakeUps;
    const wakeEmails = Queue.offer(emails, undefined);
    const step = repeatedSteps(env, shards.join(","));

    const listen = listenForEvents(database, () => {
      Queue.offerUnsafe(events, undefined);
      Queue.offerUnsafe(temporalEvents, undefined);
    });
    const deliver = onWakeOrEvery(
      "30 seconds",
      events,
      step("deliverWorkerEvents", () => deliverWorkerEvents(env, database)).pipe(
        Effect.andThen(wakeEmails),
      ),
    );
    const sendEmails = onWakeOrEvery(
      "1 minute",
      emails,
      step("sendPendingEmails", () => sendPendingEmails(database, env)).pipe(
        Effect.uninterruptible,
      ),
    );
    const sweep = every(
      "1 minute",
      Effect.all(
        [
          step("sweepCampaigns", () => sweepCampaigns(database, env)),
          step("sweepAutomations", () => sweepAutomations(database, env)),
          step("sweepRecharge", () => sweepRecharge(database, env)),
          step("releaseExpiredReservations", () =>
            releaseExpiredReservations(database, env),
          ),
          step("sweepOverdueNativeJobs", () =>
            sweepOverdueNativeJobs(env, database),
          ),
          wakeEmails,
        ].map(Effect.uninterruptible),
        { discard: true },
      ),
    );
    const prune = every(
      "1 hour",
      step("pruneTransientRecords", () => pruneTransientRecords(database)).pipe(
        Effect.uninterruptible,
      ),
    );
    // Events for Temporal wait in the database until the worker has reached it.
    const deliverToTemporal = dispatch?.pipe(
      Effect.flatMap((dispatch) =>
        onWakeOrEvery(
          "1 minute",
          temporalEvents,
          step("deliverTemporalEvents", () =>
            deliverTemporalEvents(env, database, dispatch),
          ),
        ),
      ),
    );

    return yield* Effect.raceAllFirst([
      listen,
      deliver,
      sendEmails,
      sweep,
      prune,
      ...(deliverToTemporal ? [deliverToTemporal] : []),
    ]);
  });

/** Runs until it is interrupted, and then finishes the steps that are running. */
export const runBackground = (
  env: AppEnv,
  dispatch?: Effect.Effect<Dispatch>,
): Effect.Effect<never> => {
  const databases = shardsByDatabase(env);
  const step = repeatedSteps(env, "all");
  // An alert fires when this stops, so it must not wait for any other step.
  const recordProgress = every(
    "1 minute",
    step("recordOutboxProgress", () =>
      observe(recordOutboxProgress([...databases.keys()]), "worker.outbox", env),
    ),
  );
  return Effect.raceAllFirst([
    recordProgress,
    ...[...databases].map(([database, shards]) =>
      runDatabase(env, database, shards, dispatch),
    ),
  ]);
};
