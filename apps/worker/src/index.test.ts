import { supportedEvents } from "@tx-agent-kit/application";
import {
  type DatabaseBinding,
  createMemoryKv,
  createMemoryObjectStore,
  createNoopQueue,
  createNoopWorkflow,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { offlineDatabase } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveOptionalPostgresUrls } from "./config";
import {
  drainPendingEvents,
  readWorkerDatabaseUrls,
  readWorkerOverrides,
  recordWorkerEventFailure,
  runWorkerLifecycle,
  startBackgroundWorker,
  startOutboxNotifier,
  uniqueShards,
  type DrainPendingResult,
  type MaintenanceSweepResult,
  type OutboxListenClient,
} from "./index";

/** A text[] query parameter; anything else binds no values. */
const stringList = (
  param: string | number | readonly string[] | undefined,
): readonly string[] => (typeof param === "object" ? param : []);

const makeUnitEnv = (overrides?: Partial<AppEnv>): AppEnv => ({
  CONTROL_DB: offlineDatabase(),
  SHARD_0: offlineDatabase(),
  SHARD_1: offlineDatabase(),
  JOBS: createNoopQueue(),
  EVENTS: createNoopWorkflow(),
  MAINTENANCE: createNoopWorkflow(),
  BUCKET: createMemoryObjectStore(),
  KV: createMemoryKv(),
  APP_URL: "http://127.0.0.1:4000",
  AUTH_SECRET: "worker-unit-test-secret-at-least-32-chars",
  DEFAULT_SHARD: "shard-0",
  ENVIRONMENT: "local",
  ...overrides,
});

const emptyMaintenanceResult: MaintenanceSweepResult = {
  shards: 1,
  emailsSent: 0,
  campaignsAdvanced: 0,
  automationsRan: 0,
  rechargesAttempted: 0,
  reservationsReleased: 0,
  nativeJobsSettled: 0,
  pruned: 0,
  errors: 0,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const acceptReports = () =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response());

describe("Unified background worker", () => {
  it("drains outbox on startup, runs periodic polling & maintenance, and shuts down cleanly", async () => {
    const drainCalls: number[] = [];
    const maintenancePruneFlags: boolean[] = [];
    const disposed = vi.fn(async () => {});

    const worker = await startBackgroundWorker({
      env: makeUnitEnv(),
      enableListen: false,
      enableTemporal: false,
      pollIntervalMs: 25,
      maintenanceIntervalMs: 30,
      pruneEveryCycles: 2,
      log: () => {},
      drain: async (): Promise<DrainPendingResult> => {
        drainCalls.push(Date.now());
        return { processed: 1, failed: 0 };
      },
      maintenance: async ({ includePrune }) => {
        maintenancePruneFlags.push(includePrune);
        return { ...emptyMaintenanceResult, pruned: includePrune ? 1 : 0 };
      },
      dispose: disposed,
    });

    // Startup drain ran immediately.
    expect(drainCalls.length).toBeGreaterThanOrEqual(1);

    // Wait for the ticks themselves: a fixed delay fails on a busy machine.
    await vi.waitFor(
      () => {
        expect(drainCalls.length).toBeGreaterThanOrEqual(2);
        expect(maintenancePruneFlags.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 5_000 },
    );

    await worker.close();
    // Second close is idempotent.
    await worker.close();

    expect(disposed).toHaveBeenCalledTimes(1);
    const drainsAtClose = drainCalls.length;
    const maintenanceAtClose = maintenancePruneFlags.length;
    expect(drainsAtClose).toBeGreaterThanOrEqual(2);
    expect(maintenanceAtClose).toBeGreaterThanOrEqual(2);
    expect(maintenancePruneFlags[0]).toBe(false);
    expect(maintenancePruneFlags[1]).toBe(true);

    // No further timer ticks fire after close().
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(drainCalls.length).toBe(drainsAtClose);
    expect(maintenancePruneFlags.length).toBe(maintenanceAtClose);
  });

  it("coalesces concurrent drainNow calls without overlapping executions", async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;

    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const worker = await startBackgroundWorker({
      env: makeUnitEnv(),
      enableListen: false,
      enableTemporal: false,
      pollIntervalMs: 0,
      maintenanceIntervalMs: 0,
      log: () => {},
      drain: async () => {
        runs += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (runs === 2) {
          await firstGate;
        }
        active -= 1;
        return { processed: 1, failed: 0 };
      },
      maintenance: async () => emptyMaintenanceResult,
    });

    // Run 1 was startup drain. Trigger overlapping runs 2 + queued follow-up.
    const p1 = worker.drainNow();
    const p2 = worker.drainNow();
    const p3 = worker.drainNow();
    releaseFirst();
    await Promise.all([p1, p2, p3]);
    await worker.close();

    expect(maxActive).toBe(1);
    expect(runs).toBe(3); // 1 startup + 1 active + 1 coalesced follow-up
  });

  it("starts optional Temporal workers when TEMPORAL_ENABLED=true and closes them on shutdown", async () => {
    const temporalClosed = vi.fn(async () => {});
    const temporalStarted = vi.fn(async (signal: AbortSignal) => {
      expect(signal.aborted).toBe(false);
      return { close: temporalClosed };
    });

    const worker = await startBackgroundWorker({
      env: makeUnitEnv({ TEMPORAL_ENABLED: "true" }),
      enableListen: false,
      pollIntervalMs: 0,
      maintenanceIntervalMs: 0,
      log: () => {},
      drain: async () => ({ processed: 0, failed: 0 }),
      maintenance: async () => emptyMaintenanceResult,
      startTemporal: temporalStarted,
    });

    await worker.close();
    expect(temporalStarted).toHaveBeenCalledTimes(1);
    expect(temporalClosed).toHaveBeenCalledTimes(1);
  });

  it("skips unsupported events and isolates per-event failures in drainPendingEvents", async () => {
    const fakeRows = [
      { id: "evt-1", tenant_id: "t-1", type: "feature.created" },
      { id: "evt-2", tenant_id: "t-1", type: "unknown.unsupported" },
      { id: "evt-3", tenant_id: "t-1", type: "organization.created" },
    ];
    const sharedShard = Object.assign(
      offlineDatabase(),
      {
        // No pool: the drain falls back to prepared statements.
        pool: {},
        prepare: vi.fn((sql: string) => ({
          bind: vi.fn(() => ({
            all: vi.fn(async () => ({
              results:
                sql.includes("domain_events") &&
                !sql.includes("native.job.created")
                  ? fakeRows
                  : [],
            })),
          })),
          all: vi.fn(async () => ({ results: [] })),
        })),
      },
    );

    const seen: string[] = [];
    const logs: string[] = [];
    const result = await drainPendingEvents(
      makeUnitEnv({ SHARD_0: sharedShard, SHARD_1: sharedShard }),
      {
        log: (_sev, message) => logs.push(message),
        processEvent: async (message) => {
          seen.push(message.eventId);
          if (message.eventId === "evt-1") {
            throw new Error("transient failure");
          }
        },
      },
    );

    // Deduplicated shared shard: only queried once, evt-2 skipped, evt-1 failed, evt-3 succeeded.
    expect(seen).toEqual(["evt-1", "evt-3"]);
    expect(result).toEqual({ processed: 1, failed: 1 });
    expect(logs).toContain("Outbox domain event processing failed");
  });

  it("filters supported events via type = ANY($1) so native.job.created never starves them and drains >limit bursts", async () => {
    const allEvents = [
      ...Array.from({ length: 60 }, (_, idx) => ({
        id: `native-created-${idx}`,
        tenant_id: "t-1",
        type: "native.job.created",
        created_at: idx + 1,
      })),
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: `supported-${idx}`,
        tenant_id: "t-1",
        type: "feature.created",
        created_at: 100 + idx,
      })),
    ];

    const executedSqls: string[] = [];
    const seenTypeFilters: (readonly string[])[] = [];
    const poolQuery = vi.fn(
      async (sql: string, params?: readonly (string | number | readonly string[])[]) => {
        executedSqls.push(sql);
        if (sql.includes("FROM domain_events")) {
          const types = stringList(params?.[0]);
          const excluded = new Set(stringList(params?.[1]));
          const limit = Number(params?.[3] ?? 50);
          seenTypeFilters.push(types);
          const typeSet = new Set(types);
          const matching = allEvents
            .filter((row) => typeSet.has(row.type) && !excluded.has(row.id))
            .slice(0, limit);
          return { rows: matching };
        }
        return { rows: [] };
      },
    );

    const shardWithPool = Object.assign(
      offlineDatabase(),
      {
        pool: { query: poolQuery },
        prepare: vi.fn(() => ({
          bind: vi.fn(() => ({ all: vi.fn(async () => ({ results: [] })) })),
          all: vi.fn(async () => ({ results: [] })),
        })),
      },
    );

    const processedIds: string[] = [];
    let nativeRemaining = 2;
    const nativeDrained = vi.fn(async (_db: DatabaseBinding, batchLimit: number) => {
      const take = Math.min(nativeRemaining, batchLimit);
      nativeRemaining -= take;
      return { processed: take, failed: 0 };
    });

    const result = await drainPendingEvents(
      makeUnitEnv({ SHARD_0: shardWithPool, SHARD_1: shardWithPool }),
      {
        limit: 2,
        log: () => {},
        processEvent: async (message) => {
          processedIds.push(message.eventId);
        },
        drainNativeCreated: nativeDrained,
      },
    );

    expect(
      executedSqls.some(
        (sql) =>
          sql.includes("published_at IS NULL") && sql.includes("type = ANY($1)"),
      ),
    ).toBe(true);
    expect(seenTypeFilters[0]).toEqual([...supportedEvents]);
    // All 5 supported events drained across 3 batches of limit=2 despite 60 earlier native.job.created events.
    expect(processedIds).toEqual([
      "supported-0",
      "supported-1",
      "supported-2",
      "supported-3",
      "supported-4",
    ]);
    expect(nativeDrained).toHaveBeenCalled();
    expect(result).toEqual({ processed: 7, failed: 0 });
  });

  it("includes shard-1 in uniqueShards databaseIds for shared bindings and normalized connection keys", () => {
    const shared = offlineDatabase();
    const sameBindingShards = uniqueShards(
      makeUnitEnv({ SHARD_0: shared, SHARD_1: shared }),
    );
    expect(sameBindingShards).toHaveLength(1);
    expect(sameBindingShards[0]?.databaseIds).toEqual(["shard-0", "shard-1"]);

    const shard0Alias = Object.assign(
      offlineDatabase(),
      {
        pool: {
          options: {
            connectionString: "postgres://user:pass@localhost/app?sslmode=disable",
          },
        },
      },
    );
    const shard1Alias = Object.assign(
      offlineDatabase(),
      {
        pool: {
          options: {
            connectionString:
              "postgresql://user:pass@LOCALHOST:5432/app?sslmode=disable",
          },
        },
      },
    );
    const normalizedShards = uniqueShards(
      makeUnitEnv({ SHARD_0: shard0Alias, SHARD_1: shard1Alias }),
    );
    expect(normalizedShards).toHaveLength(1);
    expect(normalizedShards[0]?.databaseIds).toEqual(["shard-0", "shard-1"]);
  });

  it("prevents a stale heartbeat rejection from closing a newly reconnected PgClient", async () => {
    let rejectFirstHeartbeat: (error: Error) => void = () => {};
    let firstHeartbeatStarted: () => void = () => {};
    const firstHeartbeatReady = new Promise<void>((resolve) => {
      firstHeartbeatStarted = resolve;
    });
    let secondClientReady: () => void = () => {};
    const secondConnected = new Promise<void>((resolve) => {
      secondClientReady = resolve;
    });

    interface FakeClient extends OutboxListenClient {
      endCalls: number;
      emitError: (error: Error) => void;
    }

    const clients: FakeClient[] = [];
    const makeFakeClient = (index: number): FakeClient => {
      const emitter = new EventEmitter();
      const fake: FakeClient = {
        endCalls: 0,
        emitError(error: Error) {
          emitter.emit("error", error);
        },
        onError(listener) {
          emitter.on("error", listener);
        },
        onEnd(listener) {
          emitter.on("end", listener);
        },
        onNotification(listener) {
          emitter.on("notification", listener);
        },
        async connect() {},
        async query(text: string) {
          if (text.includes("current_schema")) {
            return { rows: [{ channel: "outbox_new_event" }] };
          }
          if (text.startsWith("LISTEN ")) {
            if (index === 1) secondClientReady();
            return { rows: [] };
          }
          if (text === "SELECT 1" && index === 0) {
            firstHeartbeatStarted();
            return new Promise<{
              readonly rows: readonly { readonly channel?: string }[];
            }>((_resolve, reject) => {
              rejectFirstHeartbeat = reject;
            });
          }
          return { rows: [] };
        },
        async end() {
          fake.endCalls += 1;
        },
      };
      clients.push(fake);
      return fake;
    };

    let created = 0;
    const notifier = await startOutboxNotifier({
      connectionString: "postgres://localhost/test",
      onNotify: () => {},
      reconnectMs: 10,
      heartbeatSeconds: 0.02,
      log: () => {},
      createClient: () => makeFakeClient(created++),
    });

    try {
      // Wait for client 0 heartbeat to be in-flight.
      await firstHeartbeatReady;
      // Disconnect client 0 and wait for replacement client 1 to complete LISTEN.
      clients[0].emitError(new Error("postgres restarted"));
      await secondConnected;

      expect(clients).toHaveLength(2);
      const client1EndCountBefore = clients[1].endCalls;

      // Now fail client 0's stale heartbeat; it must NOT close client 1.
      rejectFirstHeartbeat(new Error("stale heartbeat timeout"));
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(clients[1].endCalls).toBe(client1EndCountBefore);
    } finally {
      await notifier.close();
    }
  });

  it("fails closed on invalid ENVIRONMENT or missing production AUTH_SECRET and forwards OTLP overrides", () => {
    expect(() =>
      readWorkerOverrides({ ENVIRONMENT: "qa" }),
    ).toThrow(/Unrecognized ENVIRONMENT/);

    expect(() =>
      readWorkerOverrides({ NODE_ENV: "production" }),
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      readWorkerOverrides({
        NODE_ENV: "production",
        ENVIRONMENT: "local",
      }),
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      readWorkerOverrides({
        NODE_ENV: "production",
        ENVIRONMENT: "staging",
        AUTH_SECRET: "short",
      }),
    ).toThrow(/AUTH_SECRET/);

    const overrides = readWorkerOverrides({
      NODE_ENV: "production",
      ENVIRONMENT: "prod",
      AUTH_SECRET: "a-very-strong-worker-secret-over-32-chars",
      OTEL_ACCESS_CLIENT_ID: "cf-worker-id",
      OTEL_ACCESS_CLIENT_SECRET: "cf-worker-secret",
      OTEL_ALLOW_INSECURE_INTERNAL: "true",
    });
    expect(overrides.ENVIRONMENT).toBe("prod");
    expect(overrides.OTEL_ACCESS_CLIENT_ID).toBe("cf-worker-id");
    expect(overrides.OTEL_ACCESS_CLIENT_SECRET).toBe("cf-worker-secret");
    expect(overrides.OTEL_ALLOW_INSECURE_INTERNAL).toBe("true");
  });

  it("loads the settings automatic top-up needs", () => {
    const settings = {
      STRIPE_SECRET_KEY: "sk_test_fixture",
      STRIPE_TOPUP_PRICE_ID: "price_fixture",
      STRIPE_TOPUP_CREDITS: "100",
    };
    expect(readWorkerOverrides(settings)).toMatchObject(settings);
  });

  it("prefers POSTGRES_*_URL over *_DATABASE_URL and rejects single DATABASE_URL plane collapse", () => {
    const both = {
      POSTGRES_CONTROL_DB_URL: "postgres://localhost/control_new",
      CONTROL_DATABASE_URL: "postgres://localhost/control_old",
      POSTGRES_SHARD_0_URL: "postgres://localhost/shard0_new",
      SHARD_0_DATABASE_URL: "postgres://localhost/shard0_old",
      POSTGRES_SHARD_1_URL: "postgres://localhost/shard1_new",
      SHARD_1_DATABASE_URL: "postgres://localhost/shard1_old",
    };
    expect(readWorkerDatabaseUrls(both)).toEqual({
      CONTROL_DB: "postgres://localhost/control_new",
      SHARD_0: "postgres://localhost/shard0_new",
      SHARD_1: "postgres://localhost/shard1_new",
    });
    expect(resolveOptionalPostgresUrls(both)).toEqual({
      CONTROL_DB: "postgres://localhost/control_new",
      SHARD_0: "postgres://localhost/shard0_new",
      SHARD_1: "postgres://localhost/shard1_new",
    });

    expect(
      readWorkerDatabaseUrls({
        CONTROL_DATABASE_URL: "postgres://localhost/control_legacy",
        SHARD_0_DATABASE_URL: "postgres://localhost/shard0_legacy",
        SHARD_1_DATABASE_URL: "postgres://localhost/shard1_legacy",
      }),
    ).toEqual({
      CONTROL_DB: "postgres://localhost/control_legacy",
      SHARD_0: "postgres://localhost/shard0_legacy",
      SHARD_1: "postgres://localhost/shard1_legacy",
    });

    expect(() =>
      readWorkerDatabaseUrls({
        DATABASE_URL: "postgres://localhost/single_collapsed_db",
      }),
    ).toThrow(
      /POSTGRES_CONTROL_DB_URL.*POSTGRES_SHARD_0_URL.*POSTGRES_SHARD_1_URL/,
    );
    expect(
      resolveOptionalPostgresUrls({
        DATABASE_URL: "postgres://localhost/single_collapsed_db",
      }),
    ).toBeUndefined();
  });

  it("claims supported events with transactional FOR UPDATE SKIP LOCKED leases so concurrent replicas never double-deliver", async () => {
    interface EventRow {
      readonly id: string;
      readonly tenant_id: string;
      readonly type: string;
      readonly created_at: number;
      published_at: number | null;
    }
    interface DeliveryRow {
      readonly id: string;
      readonly tenant_id: string;
      readonly event_id: string;
      readonly consumer: string;
      status: "pending" | "accepted" | "dead";
      attempts: number;
      lease_until: number | null;
      claim_token: string | null;
      next_attempt_at: number;
      accepted_at: number | null;
    }

    const domainEvents: EventRow[] = [
      {
        id: "evt-1",
        tenant_id: "t-1",
        type: "feature.created",
        created_at: 1000,
        published_at: null,
      },
      {
        id: "evt-2",
        tenant_id: "t-1",
        type: "organization.created",
        created_at: 1001,
        published_at: null,
      },
      {
        id: "evt-3",
        tenant_id: "t-1",
        type: "feature.created",
        created_at: 1002,
        published_at: null,
      },
    ];
    const deliveries = new Map<string, DeliveryRow>();
    const executedSqls: string[] = [];

    const runSql = (
      sql: string,
      params: readonly (string | number | readonly string[])[] = [],
    ) => {
      executedSqls.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO event_deliveries") && sql.includes("FROM domain_events")) {
        const types = new Set(stringList(params[0]));
        for (const evt of domainEvents) {
          if (evt.published_at !== null || !types.has(evt.type)) continue;
          const id = `${evt.tenant_id}:worker:${evt.id}`;
          if (!deliveries.has(id)) {
            deliveries.set(id, {
              id,
              tenant_id: evt.tenant_id,
              event_id: evt.id,
              consumer: "worker",
              status: "pending",
              attempts: 0,
              lease_until: null,
              claim_token: null,
              next_attempt_at: 0,
              accepted_at: null,
            });
          }
        }
        return { rows: [] };
      }
      if (sql.includes("UPDATE event_deliveries") && sql.includes("FOR UPDATE OF d SKIP LOCKED")) {
        const leaseUntil = Number(params[0]);
        const claimToken = String(params[1]);
        const now = Number(params[2]);
        const excluded = new Set(stringList(params[3]));
        const types = new Set(stringList(params[4]));
        const limit = Number(params[5]);
        const candidates = [...deliveries.values()]
          .filter((d) => {
            if (d.consumer !== "worker" || d.status !== "pending") return false;
            if (d.next_attempt_at > now) return false;
            if (d.lease_until !== null && d.lease_until > now) return false;
            if (excluded.has(d.event_id)) return false;
            const evt = domainEvents.find(
              (e) =>
                e.id === d.event_id &&
                e.tenant_id === d.tenant_id &&
                e.published_at === null &&
                types.has(e.type),
            );
            return evt !== undefined;
          })
          .sort((a, b) => a.next_attempt_at - b.next_attempt_at || a.id.localeCompare(b.id))
          .slice(0, limit);
        const rows = candidates.map((d) => {
          d.lease_until = leaseUntil;
          d.claim_token = claimToken;
          d.next_attempt_at = leaseUntil;
          const evt = domainEvents.find(
            (e) => e.id === d.event_id && e.tenant_id === d.tenant_id,
          );
            if (!evt) throw new Error("A delivery must reference a known event");
          return {
            id: d.event_id,
            tenant_id: d.tenant_id,
            claim_token: claimToken,
            type: evt.type,
            created_at: evt.created_at,
          };
        });
        return { rows };
      }
      if (sql.includes("SET status = 'accepted'")) {
        const id = String(params[0]);
        const acceptedAt = Number(params[3]);
        const existing = deliveries.get(id);
        if (existing) {
          existing.status = "accepted";
          existing.accepted_at = acceptedAt;
          existing.lease_until = null;
          existing.claim_token = null;
        }
        return { rows: [] };
      }
      return { rows: [] };
    };

    const transactionalShard = Object.assign(
      offlineDatabase(),
      {
        pool: {
          query: vi.fn(
            async (
              sql: string,
              params?: readonly (string | number | readonly string[])[],
            ) => runSql(sql, params),
          ),
          connect: vi.fn(async () => ({
            query: vi.fn(
              async (
                sql: string,
                params?: readonly (string | number | readonly string[])[],
              ) => runSql(sql, params),
            ),
            release: vi.fn(),
            on: vi.fn(),
            off: vi.fn(),
          })),
        },
        prepare: vi.fn(() => ({
          bind: vi.fn(() => ({ all: vi.fn(async () => ({ results: [] })) })),
          all: vi.fn(async () => ({ results: [] })),
        })),
      },
    );

    const env = makeUnitEnv({
      SHARD_0: transactionalShard,
      SHARD_1: transactionalShard,
    });

    const replicaAProcessed: string[] = [];
    const replicaBProcessed: string[] = [];
    let releaseReplicaA: () => void = () => {};
    const replicaAGate = new Promise<void>((resolve) => {
      releaseReplicaA = resolve;
    });

    // Replica A claims up to 2 events (evt-1, evt-2) and pauses while processing evt-1.
    const replicaAPromise = drainPendingEvents(env, {
      limit: 2,
      maxBatches: 1,
      log: () => {},
      processEvent: async (message) => {
        if (message.eventId === "evt-1") {
          await replicaAGate;
        }
        replicaAProcessed.push(message.eventId);
        const evt = domainEvents.find((e) => e.id === message.eventId);
        if (evt) evt.published_at = Date.now();
      },
      drainNativeCreated: async () => ({ fetched: 0, processed: 0, failed: 0 }),
    });

    // Give Replica A a tick to commit its lease transaction before Replica B wakes on NOTIFY.
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Replica B runs concurrently: leased evt-1 and evt-2 are skipped, so it only claims evt-3.
    const replicaBResult = await drainPendingEvents(env, {
      limit: 2,
      maxBatches: 1,
      log: () => {},
      processEvent: async (message) => {
        replicaBProcessed.push(message.eventId);
        const evt = domainEvents.find((e) => e.id === message.eventId);
        if (evt) evt.published_at = Date.now();
      },
      drainNativeCreated: async () => ({ fetched: 0, processed: 0, failed: 0 }),
    });

    releaseReplicaA();
    const replicaAResult = await replicaAPromise;

    expect(replicaAResult).toEqual({ processed: 2, failed: 0 });
    expect(replicaBResult).toEqual({ processed: 1, failed: 0 });
    expect(replicaAProcessed).toEqual(["evt-1", "evt-2"]);
    expect(replicaBProcessed).toEqual(["evt-3"]);
    expect(
      executedSqls.some((sql) => sql.includes("FOR UPDATE OF d SKIP LOCKED")),
    ).toBe(true);
    for (const evt of domainEvents) {
      const delivery = deliveries.get(`${evt.tenant_id}:worker:${evt.id}`);
      expect(delivery?.status).toBe("accepted");
      expect(delivery?.accepted_at).toBeTypeOf("number");
      expect(delivery?.lease_until).toBeNull();
      expect(delivery?.claim_token).toBeNull();
    }
  });

  it("increments event_deliveries.attempts atomically in SQL without a read-before-write race", async () => {
    const queries: Array<{
      readonly sql: string;
      readonly params: readonly (string | number)[];
    }> = [];
    const table = new Map<
      string,
      {
        status: "pending" | "accepted" | "dead";
        attempts: number;
        next_attempt_at: number;
        lease_until: number | null;
        claim_token: string | null;
      }
    >();

    const db = Object.assign(
      offlineDatabase(),
      {
        pool: {
          query: vi.fn(
            async (sql: string, params: readonly (string | number)[] = []) => {
              queries.push({ sql, params });
              if (
                sql.includes("INSERT INTO event_deliveries") &&
                sql.includes("attempts = event_deliveries.attempts + 1")
              ) {
                const id = String(params[0]);
                const status = params[3] === "dead" ? "dead" : "pending";
                const initialNextAttemptAt = Number(params[4]);
                const now = Number(params[5]);
                const initialDelay = Number(params[6]);
                const maxDelay = Number(params[7]);
                const multiplier = Number(params[8]);
                const jitterFactor = Number(params[9]);
                const existing = table.get(id);
                if (!existing) {
                  table.set(id, {
                    status,
                    attempts: 1,
                    next_attempt_at: initialNextAttemptAt,
                    lease_until: null,
                    claim_token: null,
                  });
                } else {
                  const prevAttempts = existing.attempts;
                  existing.attempts = prevAttempts + 1;
                  existing.lease_until = null;
                  existing.claim_token = null;
                  if (existing.status !== "accepted") {
                    existing.status = status;
                    existing.next_attempt_at =
                      status === "dead"
                        ? now
                        : now +
                          Math.floor(
                            Math.min(
                              maxDelay,
                              initialDelay *
                                multiplier ** Math.min(Math.max(0, prevAttempts), 10),
                            ) * jitterFactor,
                          );
                  }
                }
              }
              return { rows: [] };
            },
          ),
        },
      },
    );

    const row = {
      id: "evt-fail",
      tenant_id: "t-1",
      type: "feature.created",
      created_at: 1000,
    };

    // Simulate two concurrent failures against the same event.
    await Promise.all([
      recordWorkerEventFailure(db, row, { now: 2000, random: () => 0 }),
      recordWorkerEventFailure(db, row, { now: 2000, random: () => 0 }),
    ]);

    // Never issues a separate SELECT attempts read-before-write query.
    expect(
      queries.some((q) => q.sql.includes("SELECT attempts")),
    ).toBe(false);
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(q.sql).toContain("ON CONFLICT (id) DO UPDATE");
      expect(q.sql).toContain("attempts = event_deliveries.attempts + 1");
    }

    const delivery = table.get("t-1:worker:evt-fail");
    expect(delivery?.attempts).toBe(2);
    expect(delivery?.status).toBe("pending");
    expect(delivery?.next_attempt_at).toBe(2000 + 120_000);

    // Past 5-day window dead-letters atomically and increments to attempt 3.
    await recordWorkerEventFailure(db, row, {
      now: 1000 + 5 * 24 * 60 * 60 * 1000,
      random: () => 0,
    });
    expect(table.get("t-1:worker:evt-fail")?.attempts).toBe(3);
    expect(table.get("t-1:worker:evt-fail")?.status).toBe("dead");
  });

  it("continues draining remaining native.job.created batches when 1 event in a full batch fails", async () => {
    const emptyShard = Object.assign(
      offlineDatabase(),
      {
        // No pool: the drain falls back to prepared statements.
        pool: {},
        prepare: vi.fn(() => ({
          bind: vi.fn(() => ({ all: vi.fn(async () => ({ results: [] })) })),
          all: vi.fn(async () => ({ results: [] })),
        })),
      },
    );

    const batchResponses = [
      { fetched: 2, processed: 1, failed: 1 },
      { fetched: 2, processed: 2, failed: 0 },
      { fetched: 1, processed: 1, failed: 0 },
    ];
    let batchIndex = 0;
    const drainNativeCreated = vi.fn(async () => {
      const next = batchResponses[batchIndex] ?? {
        fetched: 0,
        processed: 0,
        failed: 0,
      };
      batchIndex += 1;
      return next;
    });

    const result = await drainPendingEvents(
      makeUnitEnv({ SHARD_0: emptyShard, SHARD_1: emptyShard }),
      {
        limit: 2,
        log: () => {},
        drainNativeCreated,
      },
    );

    expect(drainNativeCreated).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ processed: 4, failed: 1 });
  });

  it("reports a drain that keeps failing once, and again only after it has worked in between", async () => {
    const fetch = acceptReports();
    let broken = true;
    const worker = await startBackgroundWorker({
      env: makeUnitEnv({ SENTRY_DSN: TEST_SENTRY_DSN }),
      enableListen: false,
      enableTemporal: false,
      pollIntervalMs: 0,
      maintenanceIntervalMs: 0,
      log: () => {},
      drain: async () => {
        if (broken) throw new Error("No row for person@example.test");
        return { processed: 1, failed: 0 };
      },
      maintenance: async () => emptyMaintenanceResult,
    });
    const reportsAfter = async (drains: number) => {
      for (let drain = 0; drain < drains; drain++) await worker.drainNow();
      return sentryReports(fetch.mock.calls);
    };
    const report = {
      type: "WorkerStepFailed",
      value: "drainPendingEvents failed five times in a row",
      environment: "local",
      tags: { step: "drainPendingEvents", code: "unavailable" },
    };

    // The first drain already ran at startup.
    expect(await reportsAfter(3)).toEqual([]);
    expect(await reportsAfter(4)).toEqual([report]);
    broken = false;
    await worker.drainNow();
    broken = true;
    expect(await reportsAfter(5)).toEqual([report, report]);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain("person@");
    await worker.close();
  });

  it.each([
    {
      stop: "a Temporal worker that died",
      code: 1,
      reports: [
        {
          type: "NativeProcessFailed",
          value: "A native process stopped with an error",
          environment: "staging",
          tags: { process: "worker" },
        },
      ],
    },
    { stop: "a requested shutdown", code: 0, reports: [] },
  ] as const)(
    "sends $reports.length report(s) when the process stops for $stop",
    async ({ code, reports }) => {
      vi.stubEnv("ENVIRONMENT", "staging");
      vi.stubEnv("SENTRY_DSN", TEST_SENTRY_DSN);
      const fetch = acceptReports();
      const exit = vi.fn();
      await runWorkerLifecycle({
        start: async (onFatal) => {
          setTimeout(() => onFatal(code), 0);
          return {
            drainNow: async () => ({ processed: 0, failed: 0 }),
            runMaintenanceNow: async () => emptyMaintenanceResult,
            close: async () => {},
          };
        },
        dispose: async () => {},
        registerSignals: () => {},
        exit,
        log: () => {},
        armBackstop: () => {},
      });
      expect(exit).toHaveBeenCalledWith(code);
      expect(sentryReports(fetch.mock.calls)).toEqual(reports);
    },
  );

  it("awaits in-flight bootPromise before closing handle and disposing pools on SIGTERM during boot", async () => {
    const events: string[] = [];
    let finishBoot: () => void = () => {};
    const bootGate = new Promise<void>((resolve) => {
      finishBoot = resolve;
    });
    let triggerSigterm: (code: 0 | 1, reason: string) => void = () => {};

    const lifecyclePromise = runWorkerLifecycle({
      start: async () => {
        events.push("boot-start");
        await bootGate;
        events.push("boot-finish");
        return {
          drainNow: async () => ({ processed: 0, failed: 0 }),
          runMaintenanceNow: async () => emptyMaintenanceResult,
          close: async () => {
            events.push("worker-close");
          },
        };
      },
      dispose: async () => {
        events.push("db-dispose");
      },
      registerSignals: (shutdown) => {
        triggerSigterm = shutdown;
      },
      exit: (code) => {
        events.push(`exit:${code}`);
      },
      log: () => {},
      armBackstop: () => {},
    });

    // Wait a tick for boot to start, then fire SIGTERM while boot is still in-flight.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(["boot-start"]);

    triggerSigterm(0, "SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Pools MUST NOT be disposed while bootPromise is still pending.
    expect(events).toEqual(["boot-start"]);

    finishBoot();
    await lifecyclePromise;

    expect(events).toEqual([
      "boot-start",
      "boot-finish",
      "worker-close",
      "db-dispose",
      "exit:0",
    ]);
  });
});
