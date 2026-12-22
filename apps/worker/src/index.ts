import { Client as TemporalClient, Connection } from "@temporalio/client";
import { NativeConnection, Runtime, Worker } from "@temporalio/worker";
import {
  drainNativeCreatedEvents,
  captureDomainEvent,
  enrollEventCampaigns,
  eventRecipients,
  expiredReservations,
  loadDomainEvent,
  notifyEventRecipient,
  pruneTransientRecords,
  publishDomainEvent,
  recordOutboxProgress,
  releaseExpiredReservation,
  reportDeadEvent,
  resolveTenant,
  sendPendingEmails,
  supportedEvents,
  sweepAutomations,
  sweepCampaigns,
  sweepOverdueNativeJobs,
  sweepRecharge,
  type DrainNativeCreatedResult,
} from "@tx-agent-kit/application";
import {
  fromCause,
  normalizeDatabaseUrlKey,
  observe,
  openNodeAppEnv,
  run,
  shardBindings,
  type AppEnv,
  type DatabaseBinding,
  type NodeAppEnvOverrides,
  type OutboxMessage,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client as PgClient } from "pg";
import { activities } from "./activities";
import { nativeConfiguration, taskQueue, type NativeConfig } from "./config";
import { groupShardConnections } from "./connections";
import {
  closeNativeDatabasePools,
  directUrl,
  loadDispatch,
  withNativeDatabase,
} from "./data";
import { dispatchNative } from "./dispatch";
import { startListener } from "./listener";
import { nativeLogger } from "./logger";
import { OUTBOX_RETRY, deliveryFailureOutcome } from "./outbox-retry";
import {
  StartupAborted,
  exitAfterCleanup,
  exitBackstop,
  failureAttributes,
  isTransientTemporalError,
  nativeProcessLog,
  retryStartup,
  superviseWorker,
  type NativeLog,
} from "./resilience";
import {
  repeatedSteps,
  reportFailedExit,
  reportUndeliveredJob,
  type RepeatedStep,
} from "./sentry";
import { nativeSpan, nativeTelemetry } from "./telemetry";

export interface EventJobResult {
  readonly eventId: string;
  readonly notified: number;
  readonly enrolled: number;
}

export interface DrainPendingResult {
  readonly processed: number;
  readonly failed: number;
}

export interface MaintenanceSweepResult {
  readonly shards: number;
  readonly emailsSent: number;
  readonly campaignsAdvanced: number;
  readonly automationsRan: number;
  readonly rechargesAttempted: number;
  readonly reservationsReleased: number;
  readonly nativeJobsSettled: number;
  readonly pruned: number;
  readonly errors: number;
}

export interface UniqueShard {
  readonly databaseId: string;
  readonly databaseIds: readonly string[];
  readonly database: DatabaseBinding;
}

const DEFAULT_DRAIN_LIMIT = 50;
const MAX_DRAIN_BATCHES_PER_WAKEUP = 20;
const WORKER_EVENT_LEASE_MS = 60_000;
const SUPPORTED_EVENT_TYPES = [...supportedEvents];

let temporalRuntimeInstalled = false;

function bindingConnectionKey(database: DatabaseBinding): string | undefined {
  const connectionString = database.pool?.options?.connectionString;
  return typeof connectionString === "string" && connectionString.length > 0
    ? normalizeDatabaseUrlKey(connectionString)
    : undefined;
}

/** Deduplicate shard bindings when multiple logical shards share one DatabaseBinding pool or physical Postgres URL. */
export function uniqueShards(
  env: Pick<AppEnv, "CONTROL_DB" | "SHARD_0" | "SHARD_1">,
): readonly UniqueShard[] {
  const byBinding = new Map<
    DatabaseBinding,
    { databaseIds: string[]; database: DatabaseBinding }
  >();
  const byConnectionKey = new Map<
    string,
    { databaseIds: string[]; database: DatabaseBinding }
  >();
  const ordered: { databaseIds: string[]; database: DatabaseBinding }[] = [];

  for (const [databaseId, database] of Object.entries(shardBindings(env))) {
    const existingByBinding = byBinding.get(database);
    if (existingByBinding) {
      existingByBinding.databaseIds.push(databaseId);
      continue;
    }
    const connKey = bindingConnectionKey(database);
    if (connKey !== undefined) {
      const existingByKey = byConnectionKey.get(connKey);
      if (existingByKey) {
        existingByKey.databaseIds.push(databaseId);
        byBinding.set(database, existingByKey);
        continue;
      }
    }
    const entry = { databaseIds: [databaseId], database };
    byBinding.set(database, entry);
    if (connKey !== undefined) {
      byConnectionKey.set(connKey, entry);
    }
    ordered.push(entry);
  }

  return ordered.map((entry) => ({
    databaseId: entry.databaseIds[0],
    databaseIds: entry.databaseIds,
    database: entry.database,
  }));
}

/** Process one domain outbox event: notify recipients, enroll campaigns, and mark published. */
export function runEventJob(
  env: AppEnv,
  message: OutboxMessage,
): Effect.Effect<EventJobResult, import("@tx-agent-kit/runtime").DomainError> {
  return Effect.gen(function* () {
    const event = yield* loadDomainEvent(env, message.tenantId, message.eventId);
    const trace: TraceCarrier | undefined = event.traceContext ?? undefined;
    return yield* observe(
      Effect.gen(function* () {
        const recipients = yield* eventRecipients(env, message.tenantId, event);
        for (const recipient of recipients) {
          yield* notifyEventRecipient(env, message.tenantId, event, recipient);
        }
        const enrolled = yield* enrollEventCampaigns(
          env,
          message.tenantId,
          event,
          recipients,
        );
        yield* captureDomainEvent(env, message.tenantId, event, recipients);
        yield* publishDomainEvent(env, message.tenantId, message.eventId);
        return {
          eventId: message.eventId,
          notified: recipients.length,
          enrolled: enrolled.enrolled,
        };
      }),
      "worker.event",
      env,
      trace,
    );
  });
}

export interface PendingDomainEventRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly type: string;
  readonly created_at?: number | string;
  readonly claim_token?: string | null;
}

async function fetchPendingSupportedEvents(
  database: DatabaseBinding,
  limit: number,
  excludedIds: readonly string[],
  now: number,
  leaseMs = WORKER_EVENT_LEASE_MS,
): Promise<readonly PendingDomainEventRow[]> {
  if (database.pool && typeof database.pool.connect === "function") {
    const connection = await database.pool.connect();
    let destroy = false;
    const onConnectionError = () => {
      destroy = true;
    };
    connection.on?.("error", onConnectionError);
    try {
      await connection.query(
        `INSERT INTO event_deliveries (id, tenant_id, event_id, consumer, status, attempts, next_attempt_at)
         SELECT e.tenant_id || ':worker:' || e.id, e.tenant_id, e.id, 'worker', 'pending', 0, 0
         FROM domain_events e
         WHERE e.published_at IS NULL
           AND e.type = ANY($1)
           AND NOT EXISTS (
             SELECT 1 FROM event_deliveries d
             WHERE d.tenant_id = e.tenant_id
               AND d.event_id = e.id
               AND d.consumer = 'worker'
           )
         ON CONFLICT (id) DO NOTHING`,
        [SUPPORTED_EVENT_TYPES],
      );
      const claimToken = randomUUID();
      const leaseUntil = now + leaseMs;
      await connection.query("BEGIN");
      try {
        const claimed = await connection.query<PendingDomainEventRow>(
          `UPDATE event_deliveries
           SET lease_until = $1,
               claim_token = $2,
               next_attempt_at = $1
           WHERE id IN (
             SELECT d.id
             FROM event_deliveries d
             WHERE d.consumer = 'worker'
               AND d.status = 'pending'
               AND d.next_attempt_at <= $3
               AND (d.lease_until IS NULL OR d.lease_until <= $3)
               AND NOT (d.event_id = ANY($4))
               AND EXISTS (
                 SELECT 1
                 FROM domain_events e
                 WHERE e.id = d.event_id
                   AND e.tenant_id = d.tenant_id
                   AND e.published_at IS NULL
                   AND e.type = ANY($5)
               )
             ORDER BY d.next_attempt_at, d.id
             LIMIT $6
             FOR UPDATE OF d SKIP LOCKED
           )
           RETURNING
             event_id AS id,
             tenant_id,
             claim_token,
             (SELECT e.type FROM domain_events e WHERE e.id = event_deliveries.event_id AND e.tenant_id = event_deliveries.tenant_id) AS type,
             COALESCE(
               (SELECT e.created_at FROM domain_events e WHERE e.id = event_deliveries.event_id AND e.tenant_id = event_deliveries.tenant_id),
               0
             )::float8 AS created_at`,
          [
            leaseUntil,
            claimToken,
            now,
            excludedIds,
            SUPPORTED_EVENT_TYPES,
            limit,
          ],
        );
        await connection.query("COMMIT");
        return claimed.rows;
      } catch (error) {
        try {
          await connection.query("ROLLBACK");
        } catch {
          destroy = true;
        }
        throw error;
      }
    } finally {
      connection.off?.("error", onConnectionError);
      connection.release(destroy);
    }
  }

  if (database.pool && typeof database.pool.query === "function") {
    const queryResult = await database.pool.query<PendingDomainEventRow>(
      `SELECT e.id, e.tenant_id, e.type, e.created_at
       FROM domain_events e
       WHERE e.published_at IS NULL
         AND e.type = ANY($1)
         AND NOT (e.id = ANY($2))
         AND NOT EXISTS (
           SELECT 1 FROM event_deliveries d
           WHERE d.tenant_id = e.tenant_id
             AND d.event_id = e.id
             AND d.consumer = 'worker'
             AND (d.status = 'dead' OR (d.status = 'pending' AND d.next_attempt_at > $3))
         )
       ORDER BY e.created_at, e.id
       LIMIT $4`,
      [SUPPORTED_EVENT_TYPES, excludedIds, now, limit],
    );
    return queryResult.rows;
  }

  const excludedSet = new Set(excludedIds);
  const { results } = await database
    .prepare(
      "SELECT id, tenant_id, type FROM domain_events WHERE published_at IS NULL AND type = ANY(string_to_array(?, ',')) ORDER BY created_at, id LIMIT ?",
    )
    .bind(SUPPORTED_EVENT_TYPES.join(","), limit)
    .all<PendingDomainEventRow>();
  return results.filter((row) => !excludedSet.has(row.id));
}

/** Counts a failed event. `dead` is true when it will not be tried again. */
export async function recordWorkerEventFailure(
  database: DatabaseBinding,
  row: PendingDomainEventRow,
  options?: { readonly now?: number; readonly random?: () => number },
): Promise<{ readonly dead: boolean }> {
  if (!database.pool || typeof database.pool.query !== "function")
    return { dead: false };
  const deliveryId = `${row.tenant_id}:worker:${row.id}`;
  const now = options?.now ?? Date.now();
  const random = options?.random ?? Math.random;
  const parsedCreatedAt = Number(row.created_at);
  const createdAt =
    Number.isFinite(parsedCreatedAt) && parsedCreatedAt > 0
      ? parsedCreatedAt
      : now;
  const randomValue = random();
  const initialOutcome = deliveryFailureOutcome({
    attempts: 1,
    createdAt,
    now,
    random: () => randomValue,
  });
  const initialNextAttemptAt =
    initialOutcome.status === "pending" ? initialOutcome.nextAttemptAt : now;
  const jitter = Math.min(1, Math.max(0, OUTBOX_RETRY.policy.jitterRatio));
  const jitterFactor = 1 - jitter * randomValue;
  try {
    const { rows } = await database.pool.query<{ status: string }>(
      `INSERT INTO event_deliveries (
         id, tenant_id, event_id, consumer, status, attempts, lease_until, claim_token, next_attempt_at
       )
       VALUES ($1, $2, $3, 'worker', $4, 1, NULL, NULL, $5)
       ON CONFLICT (id) DO UPDATE
         SET attempts = event_deliveries.attempts + 1,
             lease_until = NULL,
             claim_token = NULL,
             status = CASE
               WHEN event_deliveries.status = 'accepted' THEN event_deliveries.status
               ELSE $4
             END,
             next_attempt_at = CASE
               WHEN event_deliveries.status = 'accepted' THEN event_deliveries.next_attempt_at
               WHEN $4 = 'dead' THEN $6
               ELSE $6 + FLOOR(
                 LEAST(
                   $8::double precision,
                   $7::double precision * POWER(
                     $9::double precision,
                     LEAST(GREATEST(0, event_deliveries.attempts), 10)
                   )
                 ) * $10::double precision
               )::bigint
             END
         WHERE event_deliveries.claim_token IS NULL
            OR event_deliveries.claim_token = $11
       RETURNING status`,
      [
        deliveryId,
        row.tenant_id,
        row.id,
        initialOutcome.status,
        initialNextAttemptAt,
        now,
        OUTBOX_RETRY.policy.initialDelayMs,
        OUTBOX_RETRY.policy.maxDelayMs,
        OUTBOX_RETRY.policy.multiplier,
        jitterFactor,
        row.claim_token ?? null,
      ],
    );
    return { dead: rows[0]?.status === "dead" };
  } catch {
    /* keep drain loop resilient if delivery tracking is unavailable */
    return { dead: false };
  }
}

async function markWorkerEventAccepted(
  database: DatabaseBinding,
  row: PendingDomainEventRow,
): Promise<void> {
  if (!database.pool || typeof database.pool.query !== "function") return;
  try {
    await database.pool.query(
      `INSERT INTO event_deliveries (
         id, tenant_id, event_id, consumer, status, attempts, lease_until, claim_token, next_attempt_at, accepted_at
       )
       VALUES ($1, $2, $3, 'worker', 'accepted', 0, NULL, NULL, 0, $4)
       ON CONFLICT (id) DO UPDATE
         SET status = 'accepted',
             accepted_at = EXCLUDED.accepted_at,
             lease_until = NULL,
             claim_token = NULL`,
      [`${row.tenant_id}:worker:${row.id}`, row.tenant_id, row.id, Date.now()],
    );
  } catch {
    /* ignore missing delivery row or unavailable tracking */
  }
}

/** Drain pending supported domain events and native.job.created events across all unique shards, then flush queued emails. */
export async function drainPendingEvents(
  env: AppEnv,
  options?: {
    readonly limit?: number;
    readonly maxBatches?: number;
    readonly leaseMs?: number;
    readonly log?: NativeLog;
    readonly step?: RepeatedStep;
    readonly processEvent?: (message: OutboxMessage) => Promise<void>;
    readonly drainNativeCreated?: (
      database: DatabaseBinding,
      limit: number,
    ) => Promise<
      | DrainNativeCreatedResult
      | {
          readonly fetched?: number;
          readonly processed: number;
          readonly failed: number;
        }
    >;
  },
): Promise<DrainPendingResult> {
  const limit = options?.limit ?? DEFAULT_DRAIN_LIMIT;
  const maxBatches = Math.max(
    1,
    options?.maxBatches ?? MAX_DRAIN_BATCHES_PER_WAKEUP,
  );
  const leaseMs = options?.leaseMs ?? WORKER_EVENT_LEASE_MS;
  const log = options?.log ?? nativeProcessLog;
  const step = options?.step ?? repeatedSteps(env);
  const processEvent =
    options?.processEvent ??
    (async (message: OutboxMessage) => {
      await run(runEventJob(env, message));
    });
  const drainNative =
    options?.drainNativeCreated ??
    ((database: DatabaseBinding, batchLimit: number) =>
      run(drainNativeCreatedEvents(env, database, batchLimit)));

  let processed = 0;
  let failed = 0;

  for (const { databaseId, database } of uniqueShards(env)) {
    let shardProcessed = 0;
    const seenEventIds = new Set<string>();

    for (let batch = 0; batch < maxBatches; batch += 1) {
      const rows = await fetchPendingSupportedEvents(
        database,
        limit,
        [...seenEventIds],
        Date.now(),
        leaseMs,
      );
      if (rows.length === 0) break;

      for (const row of rows) {
        seenEventIds.add(row.id);
        if (!supportedEvents.has(row.type)) continue;
        const message: OutboxMessage = {
          eventId: row.id,
          tenantId: row.tenant_id,
          databaseId,
        };
        try {
          await processEvent(message);
          await markWorkerEventAccepted(database, row);
          processed += 1;
          shardProcessed += 1;
        } catch (error) {
          failed += 1;
          const { dead } = await recordWorkerEventFailure(database, row);
          log("WARN", "Outbox domain event processing failed", {
            databaseId,
            eventId: row.id,
            ...failureAttributes(error),
          });
          if (dead) await reportDeadEvent(env, row.type, fromCause(error).code);
        }
      }

      if (rows.length < limit) break;
    }

    for (let batch = 0; batch < maxBatches; batch += 1) {
      try {
        const nativeResult = await step(
          "drainNativeCreatedEvents",
          () => drainNative(database, limit),
          databaseId,
        );
        processed += nativeResult.processed;
        failed += nativeResult.failed;
        const fetched =
          "fetched" in nativeResult && typeof nativeResult.fetched === "number"
            ? nativeResult.fetched
            : nativeResult.processed + nativeResult.failed;
        if (fetched < limit) break;
      } catch (error) {
        failed += 1;
        log("WARN", "Native job creation outbox drain failed", {
          databaseId,
          ...failureAttributes(error),
        });
        break;
      }
    }

    if (shardProcessed > 0) {
      try {
        await run(sendPendingEmails(database, env));
      } catch (error) {
        log("WARN", "Post-event email flush failed", {
          databaseId,
          ...failureAttributes(error),
        });
      }
    }
  }

  return { processed, failed };
}

/** Run scheduled maintenance across all shards: emails, campaigns, automations, recharge, expired holds, overdue native jobs, pruning. */
export async function runMaintenanceSweep(
  env: AppEnv,
  options?: {
    readonly includePrune?: boolean;
    readonly log?: NativeLog;
    readonly step?: RepeatedStep;
  },
): Promise<MaintenanceSweepResult> {
  const log = options?.log ?? nativeProcessLog;
  const step = options?.step ?? repeatedSteps(env);
  const includePrune = options?.includePrune ?? true;
  const shards = uniqueShards(env);

  let emailsSent = 0;
  let campaignsAdvanced = 0;
  let automationsRan = 0;
  let rechargesAttempted = 0;
  let reservationsReleased = 0;
  let nativeJobsSettled = 0;
  let pruned = 0;
  let errors = 0;

  const guard = async <A>(
    name: string,
    databaseId: string,
    action: () => Promise<A>,
    id = databaseId,
  ): Promise<A | undefined> => {
    try {
      return await step(name, action, id);
    } catch (error) {
      errors += 1;
      log("WARN", "Worker maintenance step failed", {
        step: name,
        databaseId,
        ...failureAttributes(error),
      });
      return undefined;
    }
  };

  for (const { databaseId, databaseIds, database } of shards) {
    const emailResult = await guard("sendPendingEmails", databaseId, () =>
      run(sendPendingEmails(database, env)),
    );
    if (emailResult) emailsSent += emailResult.sent;

    const campaignResult = await guard("sweepCampaigns", databaseId, () =>
      run(sweepCampaigns(database, env)),
    );
    if (campaignResult) campaignsAdvanced += campaignResult.advanced;

    const automationResult = await guard("sweepAutomations", databaseId, () =>
      run(sweepAutomations(database, env)),
    );
    if (automationResult) automationsRan += automationResult.ran;

    const rechargeResult = await guard("sweepRecharge", databaseId, () =>
      run(sweepRecharge(database, env, undefined, databaseIds)),
    );
    if (rechargeResult) rechargesAttempted += rechargeResult.attempted;

    const expired = await guard("expiredReservations", databaseId, () =>
      run(expiredReservations(database)),
    );
    if (expired) {
      for (const row of expired) {
        const released = await guard(
          "releaseExpiredReservation",
          databaseId,
          () => run(releaseExpiredReservation(database, env, row)),
          `${databaseId}:${row.id}`,
        );
        if (released !== undefined) reservationsReleased += 1;
      }
    }

    await guard("sweepOverdueNativeJobs", databaseId, async () => {
      const { settled, failed } = await run(
        sweepOverdueNativeJobs(env, database),
      );
      nativeJobsSettled += settled;
      if (failed > 0) throw new Error(`Could not settle ${failed} native jobs`);
    });

    if (includePrune) {
      const pruneResult = await guard("pruneTransientRecords", databaseId, () =>
        run(pruneTransientRecords(database)),
      );
      if (pruneResult?.ok) pruned += 1;
    }
  }

  return {
    shards: shards.length,
    emailsSent,
    campaignsAdvanced,
    automationsRan,
    rechargesAttempted,
    reservationsReleased,
    nativeJobsSettled,
    pruned,
    errors,
  };
}

export interface OutboxListenClient {
  onError: (listener: () => void) => void;
  onEnd: (listener: () => void) => void;
  onNotification: (listener: (channel: string) => void) => void;
  connect: () => Promise<void>;
  query: (
    text: string,
  ) => Promise<{ readonly rows: readonly { readonly channel?: string }[] }>;
  end: () => Promise<void>;
}

function wrapPgListenClient(pgClient: PgClient): OutboxListenClient {
  return {
    onError: (listener) => {
      pgClient.on("error", listener);
    },
    onEnd: (listener) => {
      pgClient.on("end", listener);
    },
    onNotification: (listener) => {
      pgClient.on("notification", (notification) => {
        listener(notification.channel);
      });
    },
    connect: async () => {
      await pgClient.connect();
    },
    query: (text) => pgClient.query<{ channel?: string }>(text),
    end: () => pgClient.end(),
  };
}

export interface OutboxNotifierHandle {
  readonly close: () => Promise<void>;
}

/** Dedicated Postgres LISTEN session that wakes the outbox event drainer on commit NOTIFY. */
export async function startOutboxNotifier(options: {
  readonly connectionString: string;
  readonly onNotify: () => void;
  readonly reconnectMs?: number;
  readonly heartbeatSeconds?: number;
  readonly log: NativeLog;
  readonly createClient?: () => OutboxListenClient;
}): Promise<OutboxNotifierHandle> {
  let stopped = false;
  let activeClient: OutboxListenClient | undefined;
  let connectingClient: OutboxListenClient | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let channel = "outbox_new_event";

  const makeClient =
    options.createClient ??
    (() =>
      wrapPgListenClient(
        new PgClient({
          connectionString: options.connectionString,
          keepAlive: true,
          connectionTimeoutMillis: 10000,
          query_timeout: 10000,
        }),
      ));

  const connect = async () => {
    if (stopped) return;
    const nextClient = makeClient();
    connectingClient = nextClient;
    let disconnected = false;
    const scheduleReconnect = () => {
      if (disconnected || stopped) return;
      disconnected = true;
      if (activeClient === nextClient) activeClient = undefined;
      if (connectingClient === nextClient) connectingClient = undefined;
      void nextClient.end().catch(() => {});
      const delay = Math.min(
        30000,
        (options.reconnectMs ?? 1000) * 2 ** Math.min(attempts++, 5),
      );
      reconnectTimer = setTimeout(
        () => {
          void connect();
        },
        delay + Math.floor((Math.random() * delay) / 4),
      );
      reconnectTimer.unref?.();
    };
    nextClient.onError(scheduleReconnect);
    nextClient.onEnd(scheduleReconnect);
    nextClient.onNotification((notifiedChannel) => {
      if (notifiedChannel === channel) options.onNotify();
    });
    try {
      await nextClient.connect();
      const scope = await nextClient.query(
        "SELECT CASE WHEN current_schema() = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(current_schema()) END AS channel",
      );
      const resolvedChannel = scope.rows[0]?.channel ?? "outbox_new_event";
      if (!/^outbox_(?:new_event|[a-f0-9]{32})$/.test(resolvedChannel)) {
        throw new Error("Invalid outbox channel");
      }
      await nextClient.query(`LISTEN ${resolvedChannel}`);
      if (stopped) {
        if (connectingClient === nextClient) connectingClient = undefined;
        await nextClient.end().catch(() => {});
        return;
      }
      channel = resolvedChannel;
      if (connectingClient === nextClient) connectingClient = undefined;
      activeClient = nextClient;
      attempts = 0;
      options.onNotify();
    } catch (error) {
      options.log("WARN", "Outbox LISTEN connection failed; reconnecting", {
        ...failureAttributes(error),
      });
      scheduleReconnect();
    }
  };

  const heartbeat = setInterval(
    () => {
      const current = activeClient;
      if (!current) return;
      void current.query("SELECT 1").catch(() => {
        void current.end().catch(() => {});
      });
    },
    (options.heartbeatSeconds ?? 30) * 1000,
  );
  heartbeat.unref?.();

  await connect();

  return {
    close: async () => {
      stopped = true;
      clearInterval(heartbeat);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      const toClose = new Set<OutboxListenClient>();
      if (activeClient) toClose.add(activeClient);
      if (connectingClient) toClose.add(connectingClient);
      activeClient = undefined;
      connectingClient = undefined;
      await Promise.all([...toClose].map((c) => c.end().catch(() => {})));
    },
  };
}

export interface TemporalWorkersHandle {
  readonly close: () => Promise<void>;
}

/**
 * Start optional Temporal rendering + agent-runtime workers and Postgres native outbox dispatcher,
 * wrapped in resilience.ts retryStartup so the process survives Temporal outages cleanly.
 */
async function startTemporalWorkers(options: {
  readonly config: NativeConfig;
  readonly targets: readonly ("rendering" | "agent-runtime")[];
  readonly signal: AbortSignal;
  readonly log: NativeLog;
  readonly onFatal?: (code: 0 | 1) => void;
}): Promise<TemporalWorkersHandle> {
  const telemetry = await nativeTelemetry(options.config.environment, "worker");
  if (!temporalRuntimeInstalled) {
    Runtime.install({ logger: nativeLogger(), ...telemetry.runtimeOptions });
    temporalRuntimeInstalled = true;
  }

  let shutdownRequested = false;
  let workerConnection: NativeConnection | undefined;
  let clientConnection: Connection | undefined;
  const activeWorkers: Worker[] = [];
  const nativeListeners: Awaited<ReturnType<typeof startListener>>[] = [];
  const workerLoops: Promise<0 | 1>[] = [];

  const cleanup = async (): Promise<void> => {
    shutdownRequested = true;
    await Promise.allSettled(
      nativeListeners.map((listener) => listener.close()),
    );
    for (const worker of activeWorkers) {
      try {
        worker.shutdown();
      } catch {
        /* worker may already be stopped */
      }
    }
    await Promise.allSettled(workerLoops);
    await clientConnection?.close().catch(() => {});
    await workerConnection?.close().catch(() => {});
    await closeNativeDatabasePools();
    await telemetry.shutdown().catch(() => {});
  };

  try {
    const startedAtMs = Date.now();
    const connectedWorker = await retryStartup(
      async () => {
        workerConnection ??= await NativeConnection.connect(
          options.config.connection,
        );
        await workerConnection.workflowService.describeNamespace({
          namespace: options.config.namespace,
        });
        return workerConnection;
      },
      {
        operation: "temporal.worker.connect",
        startedAtMs,
        signal: options.signal,
        log: options.log,
      },
    );

    clientConnection = await retryStartup(
      async () => {
        clientConnection ??= await Connection.connect(options.config.connection);
        await clientConnection.workflowService.describeNamespace({
          namespace: options.config.namespace,
        });
        return clientConnection;
      },
      {
        operation: "temporal.client.connect",
        startedAtMs,
        signal: options.signal,
        log: options.log,
      },
    );

    const client = new TemporalClient({
      connection: clientConnection,
      namespace: options.config.namespace,
      interceptors: { workflow: [telemetry.clientInterceptor] },
    });

    // Start Postgres LISTEN/NOTIFY dispatcher for native.* events.
    const shardGroups = groupShardConnections({
      "shard-0": options.config.postgresUrls?.SHARD_0 ?? directUrl("SHARD_0"),
      "shard-1": options.config.postgresUrls?.SHARD_1 ?? directUrl("SHARD_1"),
    });
    for (const group of shardGroups) {
      nativeListeners.push(
        await startListener({
          connectionString: group.connectionString,
          databaseId: group.databaseIds[0],
          recoverySeconds: options.config.recoverySeconds,
          deliver: async (message) => {
            const { placement } = await withNativeDatabase(
              (dbEnv) => run(resolveTenant(dbEnv, message.tenantId)),
              options.config,
            );
            if (!group.databaseIds.includes(placement.databaseId)) {
              throw new Error(
                "Event does not belong to its canonical physical shard",
              );
            }
            const resolvedMessage = {
              ...message,
              databaseId: placement.databaseId,
            };
            const dispatch = await loadDispatch(options.config, resolvedMessage);
            await nativeSpan("native.dispatch", dispatch.event.traceContext, () =>
              dispatchNative(client, options.config, resolvedMessage, dispatch),
            );
          },
          onDead: async () => {
            await reportUndeliveredJob(options.config);
          },
        }),
      );
    }

    for (const target of options.targets) {
      const queue = taskQueue(options.config, target);
      const worker = await retryStartup(
        () =>
          Worker.create({
            connection: connectedWorker,
            plugins: telemetry.plugins,
            namespace: options.config.namespace,
            taskQueue: queue,
            workflowsPath: fileURLToPath(
              new URL("./workflows.ts", import.meta.url),
            ),
            activities: activities(options.config, target),
            maxConcurrentActivityTaskExecutions: target === "rendering" ? 2 : 4,
          }),
        {
          operation: `temporal.worker.create.${target}`,
          startedAtMs,
          signal: options.signal,
          isRetryable: isTransientTemporalError,
          log: options.log,
        },
      );
      activeWorkers.push(worker);
      options.log("INFO", "Temporal worker polling started", {
        target,
        taskQueue: queue,
        environment: options.config.environment,
      });
      const loop = superviseWorker({
        run: worker.run(),
        shutdownRequested: () => shutdownRequested || options.signal.aborted,
        taskQueue: queue,
        log: options.log,
      });
      void loop.then((code) => {
        if (code !== 0 && !shutdownRequested && !options.signal.aborted) {
          options.onFatal?.(code);
        }
      });
      workerLoops.push(loop);
    }

    return { close: cleanup };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}

export interface BackgroundWorkerOptions {
  readonly env: AppEnv;
  readonly shardUrls?: Readonly<Record<string, string>>;
  readonly pollIntervalMs?: number;
  readonly maintenanceIntervalMs?: number;
  readonly pruneEveryCycles?: number;
  readonly enableListen?: boolean;
  readonly enableTemporal?: boolean;
  readonly temporalTargets?: readonly ("rendering" | "agent-runtime")[];
  readonly log?: NativeLog;
  readonly drain?: () => Promise<DrainPendingResult>;
  readonly maintenance?: (options: {
    readonly includePrune: boolean;
  }) => Promise<MaintenanceSweepResult>;
  readonly startTemporal?: (
    signal: AbortSignal,
  ) => Promise<TemporalWorkersHandle>;
  readonly dispose?: () => Promise<void>;
  readonly onFatal?: (code: 0 | 1) => void;
}

export interface BackgroundWorkerHandle {
  readonly drainNow: () => Promise<DrainPendingResult>;
  readonly runMaintenanceNow: (options?: {
    readonly includePrune?: boolean;
  }) => Promise<MaintenanceSweepResult>;
  readonly close: () => Promise<void>;
}

/**
 * Unified pure-Node background worker:
 * - Outbox event & notification processor (Postgres LISTEN/NOTIFY + bounded backstop polling)
 * - Periodic maintenance sweep (emails, campaigns, automations, recharge, expired holds, pruning)
 * - Optional Temporal rendering & agent-runtime workers when TEMPORAL_ENABLED === "true"
 */
export async function startBackgroundWorker(
  options: BackgroundWorkerOptions,
): Promise<BackgroundWorkerHandle> {
  const log = options.log ?? nativeProcessLog;
  const pollIntervalMs = options.pollIntervalMs ?? 30_000;
  const maintenanceIntervalMs = options.maintenanceIntervalMs ?? 60_000;
  const pruneEveryCycles = Math.max(1, options.pruneEveryCycles ?? 60);
  const enableTemporal =
    options.enableTemporal ?? options.env.TEMPORAL_ENABLED === "true";

  const step = repeatedSteps(options.env);
  const runDrainStep =
    options.drain ?? (() => drainPendingEvents(options.env, { log, step }));
  const runMaintenanceStep =
    options.maintenance ??
    ((opts: { readonly includePrune: boolean }) =>
      runMaintenanceSweep(options.env, {
        includePrune: opts.includePrune,
        log,
        step,
      }));

  let stopped = false;
  let closed = false;
  let drainingPromise: Promise<DrainPendingResult> | undefined;
  let drainPending = false;
  let maintenancePromise: Promise<MaintenanceSweepResult> | undefined;
  let maintenanceCycles = 0;
  let progressPromise: Promise<void> | undefined;

  const abortController = new AbortController();
  const notifiers: OutboxNotifierHandle[] = [];
  let temporalHandle: TemporalWorkersHandle | undefined;
  let temporalBoot: Promise<void> | undefined;

  const drainNow = (): Promise<DrainPendingResult> => {
    if (stopped) return Promise.resolve({ processed: 0, failed: 0 });
    drainPending = true;
    if (drainingPromise) return drainingPromise;

    drainingPromise = (async () => {
      let totalProcessed = 0;
      let totalFailed = 0;
      while (drainPending && !stopped) {
        drainPending = false;
        try {
          const result = await step("drainPendingEvents", runDrainStep);
          totalProcessed += result.processed;
          totalFailed += result.failed;
        } catch (error) {
          totalFailed += 1;
          log("ERROR", "Outbox drain cycle failed", {
            ...failureAttributes(error),
          });
        }
      }
      return { processed: totalProcessed, failed: totalFailed };
    })().finally(() => {
      drainingPromise = undefined;
      if (drainPending && !stopped) {
        void drainNow();
      }
    });

    return drainingPromise;
  };

  const runMaintenanceNow = (opts?: {
    readonly includePrune?: boolean;
  }): Promise<MaintenanceSweepResult> => {
    if (stopped) {
      return Promise.resolve({
        shards: 0,
        emailsSent: 0,
        campaignsAdvanced: 0,
        automationsRan: 0,
        rechargesAttempted: 0,
        reservationsReleased: 0,
        nativeJobsSettled: 0,
        pruned: 0,
        errors: 0,
      });
    }
    if (maintenancePromise) return maintenancePromise;
    maintenanceCycles += 1;
    const includePrune =
      opts?.includePrune ?? maintenanceCycles % pruneEveryCycles === 0;
    maintenancePromise = step("runMaintenanceSweep", () =>
      runMaintenanceStep({ includePrune }),
    )
      .catch((error) => {
        log("ERROR", "Maintenance sweep failed", {
          ...failureAttributes(error),
        });
        return {
          shards: 0,
          emailsSent: 0,
          campaignsAdvanced: 0,
          automationsRan: 0,
          rechargesAttempted: 0,
          reservationsReleased: 0,
          nativeJobsSettled: 0,
          pruned: 0,
          errors: 1,
        };
      })
      .finally(() => {
        maintenancePromise = undefined;
      });
    return maintenancePromise;
  };

  // Kept apart from draining and maintenance, so that it still runs when one of them hangs.
  const recordProgressNow = () => {
    progressPromise ??= step("recordOutboxProgress", async () => {
      await run(
        observe(
          recordOutboxProgress(
            uniqueShards(options.env).map(({ database }) => database),
          ),
          "worker.outbox",
          options.env,
        ),
      );
    })
      .catch((error) => {
        log("WARN", "Outbox progress check failed", {
          ...failureAttributes(error),
        });
      })
      .finally(() => {
        progressPromise = undefined;
      });
  };

  if (options.enableListen !== false && options.shardUrls) {
    const groups = groupShardConnections(options.shardUrls);
    for (const group of groups) {
      notifiers.push(
        await startOutboxNotifier({
          connectionString: group.connectionString,
          onNotify: () => {
            void drainNow();
          },
          log,
        }),
      );
    }
  }

  // Initial drain on startup so work committed before LISTEN is never missed.
  await drainNow();

  const pollTimer =
    pollIntervalMs > 0
      ? setInterval(() => {
          void drainNow();
        }, pollIntervalMs)
      : undefined;
  pollTimer?.unref?.();

  const maintenanceTimer =
    maintenanceIntervalMs > 0
      ? setInterval(() => {
          void runMaintenanceNow();
        }, maintenanceIntervalMs)
      : undefined;
  maintenanceTimer?.unref?.();

  // An alert fires when this goes missing, so it runs every minute however rare maintenance is.
  const progressTimer =
    maintenanceIntervalMs > 0
      ? setInterval(recordProgressNow, Math.min(maintenanceIntervalMs, 60_000))
      : undefined;
  progressTimer?.unref?.();

  if (enableTemporal) {
    const startTemporalFn =
      options.startTemporal ??
      (async (signal: AbortSignal) => {
        const config = await nativeConfiguration();
        const targets = options.temporalTargets ?? [
          "rendering",
          "agent-runtime",
        ];
        return startTemporalWorkers({
          config,
          targets,
          signal,
          log,
          ...(options.onFatal ? { onFatal: options.onFatal } : {}),
        });
      });

    temporalBoot = startTemporalFn(abortController.signal)
      .then((handle) => {
        if (stopped) {
          return handle.close();
        }
        temporalHandle = handle;
      })
      .catch((error) => {
        if (error instanceof StartupAborted || abortController.signal.aborted) {
          return;
        }
        log("ERROR", "Temporal workers failed to start", {
          ...failureAttributes(error),
        });
        options.onFatal?.(1);
      });
  }

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    stopped = true;
    abortController.abort();
    if (pollTimer) clearInterval(pollTimer);
    if (maintenanceTimer) clearInterval(maintenanceTimer);
    if (progressTimer) clearInterval(progressTimer);
    await Promise.all(notifiers.map((notifier) => notifier.close()));
    await temporalBoot;
    if (temporalHandle) {
      await temporalHandle.close();
      temporalHandle = undefined;
    }
    await drainingPromise;
    await maintenancePromise;
    await progressPromise;
    if (options.dispose) {
      await options.dispose();
    }
  };

  return {
    drainNow,
    runMaintenanceNow,
    close,
  };
}

export function readWorkerDatabaseUrls(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): {
  readonly CONTROL_DB: string;
  readonly SHARD_0: string;
  readonly SHARD_1: string;
} {
  const control =
    envSource.POSTGRES_CONTROL_DB_URL?.trim() ||
    envSource.CONTROL_DATABASE_URL?.trim();
  const shard0 =
    envSource.POSTGRES_SHARD_0_URL?.trim() ||
    envSource.SHARD_0_DATABASE_URL?.trim();
  const shard1 =
    envSource.POSTGRES_SHARD_1_URL?.trim() ||
    envSource.SHARD_1_DATABASE_URL?.trim();
  if (!control || !shard0 || !shard1) {
    throw new Error(
      "Database URLs are required. Set POSTGRES_CONTROL_DB_URL, POSTGRES_SHARD_0_URL, and POSTGRES_SHARD_1_URL (or legacy CONTROL_DATABASE_URL, SHARD_0_DATABASE_URL, SHARD_1_DATABASE_URL). Control and tenant planes require separate Postgres URLs.",
    );
  }
  return { CONTROL_DB: control, SHARD_0: shard0, SHARD_1: shard1 };
}

export function readWorkerOverrides(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): NodeAppEnvOverrides {
  const rawEnvironment = envSource.ENVIRONMENT;
  if (
    rawEnvironment !== undefined &&
    rawEnvironment !== "" &&
    rawEnvironment !== "local" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      `Unrecognized ENVIRONMENT "${rawEnvironment}". Expected "local", "staging", or "prod".`,
    );
  }
  if (
    envSource.NODE_ENV === "production" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      'When NODE_ENV=production, ENVIRONMENT must be explicitly set to "staging" or "prod".',
    );
  }
  const environment: "local" | "staging" | "prod" =
    rawEnvironment === "staging" || rawEnvironment === "prod"
      ? rawEnvironment
      : "local";

  const rawAuthSecret = envSource.AUTH_SECRET;
  if (
    environment !== "local" &&
    (!rawAuthSecret || rawAuthSecret.length < 32)
  ) {
    throw new Error(
      `AUTH_SECRET of at least 32 characters is required when ENVIRONMENT="${environment}".`,
    );
  }

  return {
    ENVIRONMENT: environment,
    APP_URL: envSource.APP_URL ?? "http://127.0.0.1:4000",
    AUTH_SECRET:
      rawAuthSecret ?? "local-dev-secret-change-in-production-32chars",
    DEFAULT_SHARD: envSource.DEFAULT_SHARD ?? "shard-0",
    TEMPORAL_ENABLED: envSource.TEMPORAL_ENABLED,
    NATIVE_BRIDGE_SECRET: envSource.NATIVE_BRIDGE_SECRET,
    ENABLED_MODULES: envSource.ENABLED_MODULES,
    LIFECYCLE_EMAILS: envSource.LIFECYCLE_EMAILS,
    RELEASE_COMMIT: envSource.RELEASE_COMMIT,
    POSTHOG_API_KEY: envSource.POSTHOG_API_KEY,
    POSTHOG_HOST: envSource.POSTHOG_HOST,
    SENTRY_DSN: envSource.SENTRY_DSN,
    SENTRY_SPOTLIGHT: envSource.SENTRY_SPOTLIGHT,
    LOCAL_EXTERNAL_EFFECTS: envSource.LOCAL_EXTERNAL_EFFECTS,
    RESEND_API_KEY: envSource.RESEND_API_KEY,
    EMAIL_FROM: envSource.EMAIL_FROM,
    STRIPE_SECRET_KEY: envSource.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: envSource.STRIPE_WEBHOOK_SECRET,
    STRIPE_TOPUP_PRICE_ID: envSource.STRIPE_TOPUP_PRICE_ID,
    STRIPE_TOPUP_CREDITS: envSource.STRIPE_TOPUP_CREDITS,
    OTEL_EXPORTER_OTLP_ENDPOINT: envSource.OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_ACCESS_CLIENT_ID: envSource.OTEL_ACCESS_CLIENT_ID,
    OTEL_ACCESS_CLIENT_SECRET: envSource.OTEL_ACCESS_CLIENT_SECRET,
    OTEL_ALLOW_INSECURE_INTERNAL: envSource.OTEL_ALLOW_INSECURE_INTERNAL,
    OTEL_SERVICE_NAME: envSource.OTEL_SERVICE_NAME,
    OTEL_SERVICE_VERSION: envSource.OTEL_SERVICE_VERSION,
  };
}

function parseTemporalTargets(): readonly ("rendering" | "agent-runtime")[] {
  const raw = process.env.TEMPORAL_TARGETS;
  if (!raw) return ["rendering", "agent-runtime"];
  const targets = raw
    .split(",")
    .map((part) => part.trim())
    .filter(
      (part) =>
        part === "rendering" || part === "agent-runtime",
    );
  return targets.length > 0 ? targets : ["rendering", "agent-runtime"];
}

const processEnvironment = () => ({
  environment: process.env.ENVIRONMENT ?? "local",
});

export async function runWorkerLifecycle(options: {
  readonly start: (
    onFatal: (code: 0 | 1) => void,
  ) => Promise<BackgroundWorkerHandle>;
  readonly dispose: () => Promise<void>;
  readonly registerSignals: (
    shutdown: (exitCode: 0 | 1, reason: string) => void,
  ) => void;
  readonly exit: (code: 0 | 1) => void;
  readonly onStarted?: () => void;
  readonly log?: NativeLog;
  readonly armBackstop?: () => void;
}): Promise<void> {
  const log = options.log ?? nativeProcessLog;
  const armBackstop =
    options.armBackstop ??
    exitBackstop({
      exit: (code) => options.exit(code),
      log,
    });

  let stopping = false;
  let bootAborted = false;
  let handle: BackgroundWorkerHandle | undefined;
  let bootPromise: Promise<BackgroundWorkerHandle> | undefined;
  let resolveShutdown: (() => void) | undefined;
  const shutdownDone = new Promise<void>((resolveDone) => {
    resolveShutdown = resolveDone;
  });
  // Keep libuv alive while standalone worker runs so .unref()'d reconnect/poll timers
  // never cause a silent exit code 0 during a Postgres restart.
  const keepAlive = setInterval(() => {}, 60_000);

  const shutdown = (exitCode: 0 | 1, reason: string) => {
    if (stopping) return;
    stopping = true;
    bootAborted = true;
    clearInterval(keepAlive);
    log("INFO", "Shutting down background worker", {
      reason,
      exitCode,
    });
    void exitAfterCleanup({
      exitCode,
      armBackstop,
      exit: (code) => {
        resolveShutdown?.();
        options.exit(code);
      },
      log,
      attributes: { process: "worker" },
      steps: [
        reportFailedExit(processEnvironment(), exitCode, "worker"),
        {
          name: "worker.boot.settle",
          run: async () => {
            const booted = await bootPromise?.catch(() => undefined);
            handle ??= booted;
          },
        },
        {
          name: "worker.close",
          run: async () => {
            await handle?.close();
          },
        },
        {
          name: "database.close",
          run: () => options.dispose(),
        },
      ],
    });
  };

  options.registerSignals(shutdown);

  if (bootAborted) {
    await shutdownDone;
    return;
  }

  try {
    bootPromise = options.start((code) => shutdown(code, "temporal-fatal"));
    handle = await bootPromise;
  } catch (error) {
    clearInterval(keepAlive);
    if (bootAborted) {
      await shutdownDone;
      return;
    }
    await options.dispose().catch(() => {});
    throw error;
  }

  if (bootAborted) {
    await shutdownDone;
    return;
  }

  options.onStarted?.();
  await shutdownDone;
}

async function runCli(): Promise<void> {
  const urls = readWorkerDatabaseUrls();
  const opened = openNodeAppEnv({
    urls,
    overrides: readWorkerOverrides(),
  });

  const pollIntervalMs = Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 30_000);
  const maintenanceIntervalMs = Number(
    process.env.MAINTENANCE_INTERVAL_MS ?? 60_000,
  );

  await runWorkerLifecycle({
    start: (onFatal) =>
      startBackgroundWorker({
        env: opened.env,
        shardUrls: { "shard-0": urls.SHARD_0, "shard-1": urls.SHARD_1 },
        pollIntervalMs: Number.isFinite(pollIntervalMs)
          ? pollIntervalMs
          : 30_000,
        maintenanceIntervalMs: Number.isFinite(maintenanceIntervalMs)
          ? maintenanceIntervalMs
          : 60_000,
        temporalTargets: parseTemporalTargets(),
        onFatal,
      }),
    dispose: () => opened.dispose(),
    registerSignals: (shutdown) => {
      process.once("SIGINT", () => shutdown(0, "SIGINT"));
      process.once("SIGTERM", () => shutdown(0, "SIGTERM"));
    },
    exit: (code) => process.exit(code),
    onStarted: () => {
      nativeProcessLog("INFO", "Background worker started", {
        environment: opened.env.ENVIRONMENT,
        temporalEnabled: opened.env.TEMPORAL_ENABLED === "true",
        pollIntervalMs,
        maintenanceIntervalMs,
      });
    },
  });
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  void runCli().catch(async (error) => {
    nativeProcessLog("ERROR", "Failed to start background worker", {
      ...failureAttributes(error),
    });
    await reportFailedExit(processEnvironment(), 1, "worker").run();
    process.exit(1);
  });
}
