import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeMessage } from "@tx-agent-kit/runtime";

interface QueryResultRow {
  readonly channel?: string;
  readonly id?: string;
  readonly event_id?: string;
  readonly tenant_id?: string;
  readonly attempts?: number;
  readonly created_at?: number;
}

interface FakeClientConfig {
  readonly connectionString?: string;
  readonly keepAlive?: boolean;
  readonly keepAliveInitialDelayMillis?: number;
  readonly connectionTimeoutMillis?: number;
  readonly query_timeout?: number;
}

class FakePgClient extends EventEmitter {
  static instances: FakePgClient[] = [];

  readonly queries: string[] = [];
  readonly streamDestroy = vi.fn();
  readonly connection = {
    stream: {
      destroy: (): void => {
        this.streamDestroy();
      },
    },
  };
  endCount = 0;
  ended = false;
  queryOverride:
    | ((text: string) => Promise<{ readonly rows: QueryResultRow[] }>)
    | null = null;
  endOverride: (() => Promise<void>) | null = null;

  constructor(readonly config: FakeClientConfig) {
    super();
    FakePgClient.instances.push(this);
  }

  connect(): Promise<void> {
    return Promise.resolve();
  }

  query(text: string): Promise<{ readonly rows: QueryResultRow[] }> {
    this.queries.push(text);
    if (this.queryOverride) {
      return this.queryOverride(text);
    }
    if (text.includes("current_schema()")) {
      return Promise.resolve({ rows: [{ channel: "outbox_new_event" }] });
    }
    return Promise.resolve({ rows: [] });
  }

  end(): Promise<void> {
    this.endCount += 1;
    this.ended = true;
    if (this.endOverride) {
      return this.endOverride();
    }
    return Promise.resolve();
  }
}

let claimedBatches: ReadonlyArray<ReadonlyArray<QueryResultRow>> = [];
let claimCallCount = 0;

class FakePoolClient extends EventEmitter {
  query(text: string): Promise<{ readonly rows: QueryResultRow[] }> {
    if (text.startsWith("UPDATE event_deliveries SET lease_until=")) {
      const batch = claimedBatches[claimCallCount] ?? [];
      claimCallCount += 1;
      return Promise.resolve({ rows: [...batch] });
    }
    return Promise.resolve({ rows: [] });
  }

  release(_destroy?: boolean): void {
    // no-op
  }
}

class FakePool extends EventEmitter {
  static instances: FakePool[] = [];
  ended = false;

  constructor() {
    super();
    FakePool.instances.push(this);
  }

  connect(): Promise<FakePoolClient> {
    return Promise.resolve(new FakePoolClient());
  }

  query(_text: string): Promise<{ readonly rows: QueryResultRow[] }> {
    return Promise.resolve({ rows: [] });
  }

  end(): Promise<void> {
    this.ended = true;
    return Promise.resolve();
  }
}

vi.mock("pg", () => ({
  Client: FakePgClient,
  Pool: FakePool,
}));

const { MAX_DRAIN_BATCHES, startListener } = await import("./listener");

const flush = async (): Promise<void> => {
  for (let index = 0; index < 30; index += 1) {
    await Promise.resolve();
  }
};

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let settle: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    settle = () => {
      resolve();
    };
  });
  return { promise, resolve: () => settle() };
};

beforeEach(() => {
  vi.useFakeTimers();
  FakePgClient.instances = [];
  FakePool.instances = [];
  claimedBatches = [];
  claimCallCount = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startListener hardening", () => {
  it("configures TCP keepalive initial delay and bounded timeouts on the LISTEN client", async () => {
    const handle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      deliver: async () => {},
    });

    expect(FakePgClient.instances).toHaveLength(1);
    expect(FakePgClient.instances[0]?.config).toMatchObject({
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      query_timeout: 10_000,
    });

    await handle.close();
  });

  it("keeps a no-op error listener during endClient teardown and destroys hung sockets after timeout", async () => {
    const handle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      deliver: async () => {},
    });

    const client = FakePgClient.instances[0];
    expect(client).toBeDefined();
    client!.endOverride = () => new Promise<void>(() => {});

    let closed = false;
    const closePromise = (async () => {
      await handle.close();
      closed = true;
    })();
    await flush();

    expect(() =>
      client?.emit("error", new Error("late socket reset")),
    ).not.toThrow();
    expect(closed).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    await closePromise;

    expect(closed).toBe(true);
    expect(client?.streamDestroy).toHaveBeenCalledTimes(1);
    expect(FakePool.instances[0]?.ended).toBe(true);
  });

  it("guards heartbeats against stacking and reconnects when a heartbeat hangs or fails", async () => {
    const handle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      heartbeatSeconds: 30,
      reconnectMs: 1000,
      deliver: async () => {},
    });

    const first = FakePgClient.instances[0];
    expect(first).toBeDefined();
    first!.queryOverride = (text) => {
      if (text === "SELECT 1") {
        return new Promise(() => {});
      }
      return Promise.resolve({ rows: [] });
    };

    // First tick starts one SELECT 1.
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(first?.queries.filter((q) => q === "SELECT 1")).toHaveLength(1);

    // Second tick sees heartbeatInFlight=true, does not stack, and triggers reconnect.
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(first?.queries.filter((q) => q === "SELECT 1")).toHaveLength(1);
    expect(first?.endCount).toBeGreaterThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(35_000);
    await flush();
    expect(FakePgClient.instances).toHaveLength(2);

    // Heartbeat query error on the replacement client also triggers reconnect directly.
    const second = FakePgClient.instances[1];
    expect(second).toBeDefined();
    second!.queryOverride = (text) => {
      if (text === "SELECT 1") {
        return Promise.reject(new Error("query timeout"));
      }
      return Promise.resolve({ rows: [] });
    };

    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(second?.endCount).toBeGreaterThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(35_000);
    await flush();
    expect(FakePgClient.instances).toHaveLength(3);

    await handle.close();
  });

  it("caps batches per drain pass and circuit-breaks on full-batch delivery failure", async () => {
    const delivered: NativeMessage[] = [];
    const makeRow = (id: string): QueryResultRow => ({
      id: `del-${id}`,
      event_id: `evt-${id}`,
      tenant_id: "tenant-1",
      attempts: 1,
      created_at: Date.now(),
    });

    const handle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      maxBatchesPerDrain: 2,
      deliver: async (message) => {
        delivered.push(message);
      },
    });
    expect(MAX_DRAIN_BATCHES).toBe(20);

    // 4 available batches, but maxBatchesPerDrain=2 caps a single drain pass at 2.
    claimedBatches = [
      [makeRow("1")],
      [makeRow("2")],
      [makeRow("3")],
      [makeRow("4")],
    ];
    claimCallCount = 0;
    await handle.drain();
    expect(claimCallCount).toBe(2);
    expect(delivered).toHaveLength(2);
    await handle.close();

    // Full-batch failure circuit-breaks after 1 batch instead of spinning across queued rows.
    const failingHandle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      maxBatchesPerDrain: 5,
      deliver: async () => {
        throw new Error("temporal unreachable");
      },
    });
    claimedBatches = [[makeRow("a")], [makeRow("b")], [makeRow("c")]];
    claimCallCount = 0;
    await failingHandle.drain();
    expect(claimCallCount).toBe(1);
    await failingHandle.close();
  });

  it("bounds close() waiting on a stalled in-flight drain so pool shutdown still completes", async () => {
    const hungDeliver = deferred();
    const handle = await startListener({
      connectionString: "postgresql://postgres:postgres@localhost:5432/app",
      databaseId: "shard-0",
      recoverySeconds: 3600,
      deliver: async () => {
        await hungDeliver.promise;
      },
    });

    claimedBatches = [
      [
        {
          id: "del-hung",
          event_id: "evt-hung",
          tenant_id: "tenant-1",
          attempts: 1,
          created_at: Date.now(),
        },
      ],
    ];
    claimCallCount = 0;
    const drainPromise = handle.drain();
    await flush();

    let closed = false;
    const closePromise = (async () => {
      await handle.close();
      closed = true;
    })();
    await flush();
    expect(closed).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    await closePromise;

    expect(closed).toBe(true);
    expect(FakePool.instances[0]?.ended).toBe(true);

    hungDeliver.resolve();
    await drainPromise;
  });
});
