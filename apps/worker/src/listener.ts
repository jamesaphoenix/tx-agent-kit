import { Client as PgClient, Pool } from "pg";
import { randomUUID } from "node:crypto";
import type { NativeMessage } from "@tx-agent-kit/runtime";
import { deliveryFailureOutcome } from "./outbox-retry";

const LISTENER_CONNECTION_TIMEOUT_MS = 10_000;
const LISTENER_QUERY_TIMEOUT_MS = 10_000;
const LISTENER_KEEP_ALIVE_INITIAL_DELAY_MS = 10_000;
const END_CLIENT_TIMEOUT_MS = 5000;
const STOP_IN_FLIGHT_TIMEOUT_MS = 10_000;
export const MAX_DRAIN_BATCHES = 20;

interface PgClientSocket {
  readonly destroy?: () => void;
}

interface PgClientInternal {
  readonly connection?: {
    readonly stream?: PgClientSocket;
  };
}

const destroyClientStream = (pgClient: PgClient): void => {
  const internal: PgClientInternal = pgClient;
  try {
    internal.connection?.stream?.destroy?.();
  } catch {
    // Best-effort socket destroy during teardown.
  }
};

const awaitBounded = async (
  promises: ReadonlyArray<Promise<void>>,
  timeoutMs: number,
): Promise<boolean> => {
  if (promises.length === 0) {
    return true;
  }
  let resolveTimeout: (() => void) | undefined;
  const timeoutPromise = new Promise<boolean>((resolve) => {
    resolveTimeout = () => {
      resolve(false);
    };
  });
  const timer = setTimeout(() => {
    resolveTimeout?.();
  }, timeoutMs);
  timer.unref();
  const settledAll = async (): Promise<boolean> => {
    await Promise.allSettled(promises);
    return true;
  };
  try {
    return await Promise.race([settledAll(), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
};

export interface ListenerOptions {
  connectionString: string;
  recoverySeconds?: number;
  heartbeatSeconds?: number;
  reconnectMs?: number;
  maxBatchesPerDrain?: number;
  deliver: (message: NativeMessage) => Promise<void>;
  databaseId: string;
  onDrain?: () => void;
  onReady?: () => void;
}

/** A dedicated session for LISTEN, and short leased transactions for claims. No transaction crosses a Temporal RPC. */
export async function startListener(options: ListenerOptions) {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: 2,
    connectionTimeoutMillis: LISTENER_CONNECTION_TIMEOUT_MS,
  });
  pool.on("error", () => {
    console.error("Postgres outbox pool unavailable");
  });

  const maxBatches = Math.max(
    1,
    options.maxBatchesPerDrain ?? MAX_DRAIN_BATCHES,
  );
  let stopped = false,
    listener: PgClient | undefined,
    listenerFail: (() => void) | undefined,
    connectingClient: PgClient | undefined,
    reconnect: ReturnType<typeof setTimeout> | undefined;
  let draining: Promise<void> | undefined,
    pending = false,
    attempts = 0,
    heartbeatInFlight = false;
  const pendingTeardowns = new Set<Promise<void>>();

  const endClient = async (pgClient: PgClient): Promise<void> => {
    pgClient.removeAllListeners();
    // Keep a no-op error listener attached during and after teardown so a late
    // socket error emitted while closing never crashes the worker process.
    pgClient.on("error", () => {});
    const endPromise = pgClient.end().catch(() => {});
    const closedInTime = await awaitBounded([endPromise], END_CLIENT_TIMEOUT_MS);
    if (!closedInTime) {
      console.warn("Outbox listener client.end() timed out; destroying socket");
      destroyClientStream(pgClient);
    }
  };

  const trackTeardown = (pgClient: PgClient): Promise<void> => {
    const teardown = endClient(pgClient);
    pendingTeardowns.add(teardown);
    void teardown.finally(() => {
      pendingTeardowns.delete(teardown);
    });
    return teardown;
  };

  const drain = () => {
    if (stopped) return Promise.resolve();
    pending = true;
    if (draining) return draining;
    draining = (async () => {
      while (pending && !stopped) {
        pending = false;
        options.onDrain?.();
        await pool.query(`INSERT INTO event_deliveries (id,tenant_id,event_id,consumer,status,attempts,next_attempt_at)
          SELECT e.tenant_id || ':temporal:' || e.id,e.tenant_id,e.id,'temporal','pending',0,0 FROM domain_events e WHERE e.type IN ('native.requested','native.resumed','native.cancelled','native.completed') AND NOT EXISTS (SELECT 1 FROM event_deliveries d WHERE d.tenant_id = e.tenant_id AND d.event_id = e.id AND d.consumer = 'temporal') ON CONFLICT DO NOTHING`);
        for (let batchIndex = 0; batchIndex < maxBatches && !stopped; batchIndex += 1) {
          const token = randomUUID(),
            now = Date.now();
          const connection = await pool.connect();
          let destroy = false;
          const onConnectionError = () => {
            destroy = true;
          };
          connection.on("error", onConnectionError);
          let rows: {
            id: string;
            event_id: string;
            tenant_id: string;
            attempts: number;
            created_at: number;
          }[];
          try {
            await connection.query("BEGIN");
            const result = await connection.query<{
              id: string;
              event_id: string;
              tenant_id: string;
              attempts: number;
              created_at: number;
            }>(
              `UPDATE event_deliveries SET lease_until=$1,claim_token=$2,attempts=attempts+1 WHERE id IN (
              SELECT id FROM event_deliveries WHERE consumer='temporal' AND status='pending' AND next_attempt_at <= $3 AND (lease_until IS NULL OR lease_until < $3) ORDER BY next_attempt_at LIMIT 10 FOR UPDATE SKIP LOCKED
            ) RETURNING id,event_id,tenant_id,attempts::int AS attempts,
              -- The retry window runs from the event's creation; a missing event row is past it.
              COALESCE((SELECT e.created_at FROM domain_events e WHERE e.id=event_deliveries.event_id AND e.tenant_id=event_deliveries.tenant_id),0)::float8 AS created_at`,
              [now + 60000, token, now],
            );
            rows = result.rows;
            await connection.query("COMMIT");
          } catch (error) {
            try {
              await connection.query("ROLLBACK");
            } catch {
              destroy = true;
            }
            throw error;
          } finally {
            connection.off("error", onConnectionError);
            connection.release(destroy);
          }
          if (!rows.length) break;
          let acceptedCount = 0;
          let failedCount = 0;
          await Promise.all(
            rows.map(async (row) => {
              if (stopped) return;
              try {
                await options.deliver({
                  eventId: row.event_id,
                  tenantId: row.tenant_id,
                  databaseId: options.databaseId,
                });
                await pool.query(
                  "UPDATE event_deliveries SET status='accepted',accepted_at=$1,lease_until=NULL,claim_token=NULL WHERE id=$2 AND claim_token=$3",
                  [Date.now(), row.id, token],
                );
                acceptedCount += 1;
              } catch {
                failedCount += 1;
                const now = Date.now();
                const outcome = deliveryFailureOutcome({
                  attempts: row.attempts,
                  createdAt: row.created_at,
                  now,
                });
                const dead = outcome.status === "dead";
                await pool.query(
                  "UPDATE event_deliveries SET status=$1,lease_until=NULL,claim_token=NULL,next_attempt_at=$2 WHERE id=$3 AND claim_token=$4",
                  [
                    outcome.status,
                    outcome.status === "pending" ? outcome.nextAttemptAt : now,
                    row.id,
                    token,
                  ],
                );
                console.error(
                  dead
                    ? "Native outbox delivery dead-lettered; inspect and explicitly replay"
                    : "Native outbox delivery will retry",
                );
              }
            }),
          );
          if (acceptedCount === 0 && failedCount > 0) {
            console.warn(
              "Outbox drain circuit-breaking after full-batch delivery failure",
            );
            break;
          }
        }
      }
    })()
      .catch(() => {
        console.error(
          "Postgres outbox drain failed; recovery sweep will retry",
        );
      })
      .finally(() => {
        draining = undefined;
        if (pending && !stopped) void drain();
      });
    return draining;
  };

  let channel = "outbox_new_event";
  const connect = async () => {
    if (stopped) return;
    if (listener) {
      const stale = listener;
      listener = undefined;
      listenerFail = undefined;
      heartbeatInFlight = false;
      await trackTeardown(stale);
      if (stopped) return;
    }
    const client = new PgClient({
      connectionString: options.connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: LISTENER_KEEP_ALIVE_INITIAL_DELAY_MS,
      connectionTimeoutMillis: LISTENER_CONNECTION_TIMEOUT_MS,
      query_timeout: LISTENER_QUERY_TIMEOUT_MS,
    });
    connectingClient = client;
    let disconnected = false;
    const isSuperseded = () =>
      stopped || disconnected || (connectingClient !== client && listener !== client);
    const failed = () => {
      if (disconnected || stopped) return;
      disconnected = true;
      if (listener === client) {
        listener = undefined;
        listenerFail = undefined;
        heartbeatInFlight = false;
      }
      if (connectingClient === client) connectingClient = undefined;
      trackTeardown(client);
      if (reconnect) return;
      const delay = Math.min(
        30000,
        (options.reconnectMs ?? 1000) * 2 ** Math.min(attempts++, 5),
      );
      reconnect = setTimeout(
        () => {
          reconnect = undefined;
          void connect();
        },
        delay + Math.floor((Math.random() * delay) / 4),
      );
      reconnect.unref();
    };
    client.on("error", failed);
    client.on("end", failed);
    client.on("notification", (notification) => {
      if (notification.channel === channel) void drain();
    });
    try {
      await client.connect();
      if (isSuperseded()) {
        if (connectingClient === client) connectingClient = undefined;
        await trackTeardown(client);
        return;
      }
      const scope = await client.query<{ channel: string }>(
        "SELECT CASE WHEN current_schema() = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(current_schema()) END AS channel",
      );
      const resolvedChannel = scope.rows[0]?.channel ?? "outbox_new_event";
      if (!/^outbox_(?:new_event|[a-f0-9]{32})$/.test(resolvedChannel)) {
        throw new Error("Invalid outbox channel");
      }
      await client.query(`LISTEN ${resolvedChannel}`);
      if (isSuperseded()) {
        if (connectingClient === client) connectingClient = undefined;
        await trackTeardown(client);
        return;
      }
      channel = resolvedChannel;
      if (connectingClient === client) connectingClient = undefined;
      listener = client;
      listenerFail = failed;
      heartbeatInFlight = false;
      attempts = 0;
      await drain(); // LISTEN has committed before inspecting durable work.
      if (!isSuperseded()) {
        options.onReady?.();
      }
    } catch {
      failed();
    }
  };
  const sweep = setInterval(
    () => {
      if (stopped) return;
      void drain();
    },
    (options.recoverySeconds ?? 60) * 1000,
  );
  sweep.unref();
  const heartbeat = setInterval(
    () => {
      if (stopped) return;
      const current = listener;
      const failCurrent = listenerFail;
      if (!current || !failCurrent) return;
      if (heartbeatInFlight) {
        console.error(
          "Outbox listener heartbeat still in flight; reconnecting",
        );
        failCurrent();
        return;
      }
      heartbeatInFlight = true;
      void current
        .query("SELECT 1")
        .catch(() => {
          if (listener === current) {
            console.error("Outbox listener heartbeat failed; reconnecting");
            failCurrent();
          }
        })
        .finally(() => {
          if (listener === current) {
            heartbeatInFlight = false;
          }
        });
    },
    (options.heartbeatSeconds ?? 30) * 1000,
  );
  heartbeat.unref();
  await connect();
  return {
    drain,
    async close() {
      stopped = true;
      clearInterval(sweep);
      clearInterval(heartbeat);
      if (reconnect) {
        clearTimeout(reconnect);
        reconnect = undefined;
      }
      const toClose = new Set<PgClient>();
      if (listener) toClose.add(listener);
      if (connectingClient) toClose.add(connectingClient);
      listener = undefined;
      listenerFail = undefined;
      connectingClient = undefined;
      heartbeatInFlight = false;
      await Promise.all([...toClose].map((client) => trackTeardown(client)));
      if (pendingTeardowns.size > 0) {
        await Promise.allSettled(pendingTeardowns);
      }
      const activeDrain = draining;
      if (activeDrain) {
        const drainedInTime = await awaitBounded(
          [activeDrain],
          STOP_IN_FLIGHT_TIMEOUT_MS,
        );
        if (!drainedInTime) {
          console.warn(
            "Outbox listener close timed out waiting for in-flight drain",
          );
        }
      }
      await pool.end();
    },
  };
}
