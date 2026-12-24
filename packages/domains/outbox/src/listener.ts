// Tells the worker at once that a commit added events. The trigger in triggers.postgres.sql sends the
// notification. It is only a hint: which events are waiting, the receipts in the database say.
import {
  attempt,
  failure,
  fromCause,
  type DatabaseBinding,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { Deferred, Effect } from "effect";
import { Client } from "pg";

/** Every schema has its own channel, so worktrees and tests on one server do not wake each other. */
const CHANNEL =
  "SELECT CASE WHEN current_schema() = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(current_schema()) END AS channel";

/** Listens until the connection is lost. */
const listen = (database: DatabaseBinding, onEvent: () => void) =>
  Effect.gen(function* () {
    const lost = yield* Deferred.make<never, DomainError>();
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => {
        // Listening needs a connection of its own: the pool hands its connections to other queries.
        const listener = new Client({
          ...database.pool.options,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
          connectionTimeoutMillis: 10_000,
          query_timeout: 10_000,
        });
        // Node ends the process when nobody listens for a connection's error.
        listener.on("error", (error) => Deferred.doneUnsafe(lost, Effect.fail(fromCause(error))));
        listener.on("end", () =>
          Deferred.doneUnsafe(
            lost,
            Effect.fail(failure("unavailable", "The connection was closed")),
          ),
        );
        listener.on("notification", onEvent);
        return listener;
      }),
      (listener) =>
        attempt(() => listener.end()).pipe(
          Effect.timeout("5 seconds"),
          Effect.tapErrorTag("TimeoutError", () =>
            Effect.try({
              try: () => {
                listener.connection?.stream?.destroy?.();
              },
              catch: fromCause,
            }).pipe(
              Effect.ignore({
                log: "Warn",
                message: "The outbox listener socket could not be destroyed",
              }),
            ),
          ),
          Effect.ignore({
            log: "Warn",
            message: "The outbox listener did not close",
          }),
        ),
    );
    yield* attempt(() => client.connect());
    const { rows } = yield* attempt(() =>
      client.query<{ channel: string }>(CHANNEL),
    );
    for (const { channel } of rows)
      yield* attempt(() =>
        client.query(`LISTEN ${client.escapeIdentifier(channel)}`),
      );
    // Events may have come while nobody was listening.
    onEvent();
    // A connection can also die without a word, so ask it something now and then.
    return yield* Effect.raceFirst(
      Deferred.await(lost),
      attempt(() => client.query("SELECT 1")).pipe(
        Effect.timeout("10 seconds"),
        Effect.delay("30 seconds"),
        Effect.forever,
      ),
    );
  }).pipe(Effect.scoped);

/** Calls `onEvent` after every commit that added events, and each time it has connected. Never ends. */
export const listenForEvents = (
  database: DatabaseBinding,
  onEvent: () => void,
): Effect.Effect<never> =>
  listen(database, onEvent).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Listening for outbox events failed; connecting again", error),
    ),
    Effect.andThen(Effect.sleep("5 seconds")),
    Effect.forever,
  );
