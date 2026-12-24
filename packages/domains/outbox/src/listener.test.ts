import { EventEmitter } from "node:events";
import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeClientConfig {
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
  queryOverride:
    | ((text: string) => Promise<{ readonly rows: ReadonlyArray<{ readonly channel?: string }> }>)
    | null = null;
  endOverride: (() => Promise<void>) | null = null;

  constructor(readonly config: FakeClientConfig) {
    super();
    FakePgClient.instances.push(this);
  }

  connect(): Promise<void> {
    return Promise.resolve();
  }

  escapeIdentifier(identifier: string): string {
    return `"${identifier.replaceAll('"', '""')}"`;
  }

  query(text: string): Promise<{ readonly rows: ReadonlyArray<{ readonly channel?: string }> }> {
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
    if (this.endOverride) {
      return this.endOverride();
    }
    return Promise.resolve();
  }
}

vi.mock("pg", async (importOriginal) => {
  const actual = await importOriginal<typeof import("pg")>();
  return {
    ...actual,
    Client: FakePgClient,
  };
});

const { Pool } = await import("pg");
const { DatabaseBinding } = await import("@tx-agent-kit/runtime");
const { listenForEvents } = await import("./listener");

const TEST_URL = "postgresql://postgres:postgres@localhost:5432/app";

const flush = async (): Promise<void> => {
  for (let index = 0; index < 30; index += 1) {
    await Promise.resolve();
  }
};

const requireClient = (index: number): FakePgClient => {
  const client = FakePgClient.instances[index];
  if (!client) {
    throw new Error(`Expected FakePgClient instance at index ${index}`);
  }
  return client;
};

let database: InstanceType<typeof DatabaseBinding>;

beforeEach(() => {
  vi.useFakeTimers();
  FakePgClient.instances = [];
  database = new DatabaseBinding(new Pool({ connectionString: TEST_URL }));
});

afterEach(async () => {
  await database.pool.end();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("listenForEvents hardening", () => {
  it("configures TCP keepalive delay and bounded timeouts on the LISTEN client", async () => {
    let wakes = 0;
    const fiber = Effect.runFork(
      listenForEvents(database, () => {
        wakes += 1;
      }),
    );
    await flush();

    expect(FakePgClient.instances).toHaveLength(1);
    expect(wakes).toBe(1);
    expect(requireClient(0).config).toMatchObject({
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      query_timeout: 10_000,
    });

    await Effect.runPromise(Fiber.interrupt(fiber));
  });

  it("destroys the hung socket stream when listener.end() times out after 5 seconds", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fiber = Effect.runFork(
      listenForEvents(database, () => {}),
    );
    await flush();

    const client = requireClient(0);
    client.endOverride = () => new Promise<void>(() => {});

    let interrupted = false;
    const interruptPromise = Effect.runPromise(Fiber.interrupt(fiber)).then(
      () => {
        interrupted = true;
      },
    );
    await flush();
    expect(interrupted).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    await interruptPromise;

    expect(interrupted).toBe(true);
    expect(client.endCount).toBe(1);
    expect(client.streamDestroy).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/The outbox listener did not close/),
      expect.anything(),
    );
  });

  it("times out a hung heartbeat SELECT 1 after 10 seconds and reconnects", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fiber = Effect.runFork(
      listenForEvents(database, () => {}),
    );
    await flush();

    const first = requireClient(0);
    first.queryOverride = (text) => {
      if (text === "SELECT 1") {
        return new Promise(() => {});
      }
      return Promise.resolve({ rows: [] });
    };

    // Advance 30s so the first heartbeat SELECT 1 is issued.
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(first.queries.filter((q) => q === "SELECT 1")).toHaveLength(1);
    expect(FakePgClient.instances).toHaveLength(1);

    // Advance 10s so Effect.timeout bounds the hung SELECT 1 and tears down the client.
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(first.endCount).toBe(1);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/Listening for outbox events failed/),
      expect.anything(),
    );

    // Advance past the 5s reconnect backoff so a replacement client connects.
    await vi.advanceTimersByTimeAsync(6_000);
    await flush();
    expect(FakePgClient.instances).toHaveLength(2);

    await Effect.runPromise(Fiber.interrupt(fiber));
  });
});
