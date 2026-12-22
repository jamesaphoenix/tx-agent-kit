import { assert, afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryRateLimiter,
  createMemoryKv,
  createMemoryObjectStore,
  createNoopQueue,
  createNoopWorkflow,
  openNodeAppEnv,
} from "./env";
import { databaseTestRuntime, env, initTestRuntime } from "./testing";

describe("Pure Node runtime env adapters", () => {
  afterEach(async () => {
    await databaseTestRuntime.dispose();
  });

  it("stores, prefixes, expires, and deletes keys in createMemoryKv", async () => {
    const kv = createMemoryKv();
    await kv.put("session:1", "alice");
    await kv.put("session:2", "bob");
    await kv.put("other:1", "carol");
    await kv.put("ephemeral:1", "gone", { expirationTtl: 0 });

    expect(await kv.get("session:1")).toBe("alice");
    expect(await kv.get("ephemeral:1")).toBeNull();
    expect(await kv.list?.({ prefix: "session:" })).toEqual({
      keys: [{ name: "session:1" }, { name: "session:2" }],
    });

    await kv.delete("session:1");
    expect(await kv.get("session:1")).toBeNull();
  });

  it("stores strings, Uint8Array, ArrayBuffer, and ReadableStream in createMemoryObjectStore", async () => {
    const store = createMemoryObjectStore();
    await store.put("hello.txt", "hello world", {
      customMetadata: { contentType: "text/plain" },
    });
    const textObj = await store.get("hello.txt");
    assert(textObj);
    expect(await textObj.text()).toBe("hello world");
    expect(textObj.customMetadata).toEqual({ contentType: "text/plain" });
    expect(new Uint8Array(await textObj.arrayBuffer())).toEqual(
      new TextEncoder().encode("hello world"),
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });
    await store.put("bin", stream);
    const binObj = await store.get("bin");
    assert(binObj);
    expect(new Uint8Array(await binObj.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );

    await store.delete("hello.txt");
    expect(await store.get("hello.txt")).toBeNull();
  });

  it("enforces per-key limits in createInMemoryRateLimiter", async () => {
    const limiter = createInMemoryRateLimiter({ limit: 2, windowMs: 60_000 });
    expect(await limiter.limit({ key: "ip:1" })).toEqual({ success: true });
    expect(await limiter.limit({ key: "ip:1" })).toEqual({ success: true });
    expect(await limiter.limit({ key: "ip:1" })).toEqual({ success: false });
    expect(await limiter.limit({ key: "ip:2" })).toEqual({ success: true });
  });

  it("normalizes long keys, prunes expired buckets, and enforces maxKeys eviction in createInMemoryRateLimiter", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

      // Keys longer than 128 chars share the truncated 128-char bucket.
      const prefix = "k".repeat(128);
      const bounded = createInMemoryRateLimiter({
        limit: 1,
        windowMs: 1_000,
        maxKeys: 2,
      });
      expect(await bounded.limit({ key: `  ${prefix}-a  ` })).toEqual({
        success: true,
      });
      expect(await bounded.limit({ key: `${prefix}-b` })).toEqual({
        success: false,
      });

      // Inserting past maxKeys evicts the oldest active key (prefix), keeping newer keys.
      expect(await bounded.limit({ key: "second" })).toEqual({ success: true });
      expect(await bounded.limit({ key: "third" })).toEqual({ success: true });
      expect(await bounded.limit({ key: "second" })).toEqual({
        success: false,
      });
      // prefix was evicted when "third" arrived, so it starts a fresh bucket now.
      expect(await bounded.limit({ key: `${prefix}-a` })).toEqual({
        success: true,
      });

      // Expired buckets are pruned before evicting live buckets.
      const expiryLimiter = createInMemoryRateLimiter({
        limit: 1,
        windowMs: 1_000,
        maxKeys: 2,
      });
      expect(await expiryLimiter.limit({ key: "old" })).toEqual({
        success: true,
      });
      vi.advanceTimersByTime(500);
      expect(await expiryLimiter.limit({ key: "live" })).toEqual({
        success: true,
      });
      vi.advanceTimersByTime(600); // t=1100: "old" expired at 1000, "live" expires at 1500
      expect(await expiryLimiter.limit({ key: "fresh" })).toEqual({
        success: true,
      });
      // "live" was NOT evicted because expired "old" was pruned first.
      expect(await expiryLimiter.limit({ key: "live" })).toEqual({
        success: false,
      });

      // Advancing past "live"'s window resets it cleanly.
      vi.advanceTimersByTime(500); // t=1600
      expect(await expiryLimiter.limit({ key: "live" })).toEqual({
        success: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("performs O(1) amortized head-pruning and bounded eviction when full of live entries", async () => {
    const maxKeys = 2_000;
    const limiter = createInMemoryRateLimiter({
      limit: 1,
      windowMs: 60_000,
      maxKeys,
    });

    // Fill map to capacity with live keys, then insert 2x more unique live keys while full.
    // With head-pruning, each call breaks on the first live entry in O(1) instead of scanning all maxKeys entries.
    const totalUniqueKeys = maxKeys * 3;
    const startedAt = performance.now();
    for (let i = 0; i < totalUniqueKeys; i += 1) {
      expect(await limiter.limit({ key: `live-${i}` })).toEqual({
        success: true,
      });
    }
    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs).toBeLessThan(1_000);

    // The newest maxKeys entries remain tracked and rate-limited.
    expect(
      await limiter.limit({ key: `live-${totalUniqueKeys - 1}` }),
    ).toEqual({ success: false });
    expect(
      await limiter.limit({ key: `live-${totalUniqueKeys - maxKeys}` }),
    ).toEqual({ success: false });
    // Earlier keys were evicted in FIFO order.
    expect(await limiter.limit({ key: "live-0" })).toEqual({ success: true });

    // Head-pruning removes only the expired prefix and preserves live tail entries.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const mixed = createInMemoryRateLimiter({
        limit: 1,
        windowMs: 1_000,
        maxKeys: 3,
      });
      expect(await mixed.limit({ key: "a" })).toEqual({ success: true }); // resetAt = 1000
      vi.advanceTimersByTime(400);
      expect(await mixed.limit({ key: "b" })).toEqual({ success: true }); // resetAt = 1400
      vi.advanceTimersByTime(400);
      expect(await mixed.limit({ key: "c" })).toEqual({ success: true }); // resetAt = 1800
      // At t=1100, "a" is expired while "b" and "c" are still live.
      // Re-inserting expired "a" deletes and appends it at the tail (resetAt = 2100), preserving sorted order.
      vi.advanceTimersByTime(300);
      expect(await mixed.limit({ key: "a" })).toEqual({ success: true });
      // At t=1500, "b" is now at the head and expired while "c" (1800) and "a" (2100) are live.
      vi.advanceTimersByTime(400);
      expect(await mixed.limit({ key: "d" })).toEqual({ success: true }); // prunes "b", keeps "c" and "a"
      expect(await mixed.limit({ key: "c" })).toEqual({ success: false });
      expect(await mixed.limit({ key: "a" })).toEqual({ success: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("creates noop queue and workflow adapters", async () => {
    const queue = createNoopQueue<{ id: string }>();
    await expect(queue.send({ id: "1" })).resolves.toBeUndefined();
    await expect(
      queue.sendBatch?.([{ body: { id: "2" } }]),
    ).resolves.toBeUndefined();

    const workflow = createNoopWorkflow<{ id: string }>();
    await expect(
      workflow.create({ id: "wf-1", params: { id: "1" } }),
    ).resolves.toBeUndefined();
    const instance = await workflow.get?.("wf-1");
    await expect(
      instance?.sendEvent({ type: "ping", payload: { ok: true } }),
    ).resolves.toBeUndefined();
  });

  it("opens and disposes openNodeAppEnv and lazy Node testing runtime cleanly", async () => {
    const urls = {
      CONTROL_DB: "postgres://postgres:postgres@127.0.0.1:5432/test_control",
      SHARD_0: "postgres://postgres:postgres@127.0.0.1:5432/test_shard_0",
      SHARD_1: "postgres://postgres:postgres@127.0.0.1:5432/test_shard_1",
    };
    const defaultOpened = openNodeAppEnv({ urls });
    expect(defaultOpened.env.APP_URL).toBe("http://127.0.0.1:4000");
    await defaultOpened.dispose();

    const opened = openNodeAppEnv({
      urls,
      overrides: {
        APP_URL: "http://127.0.0.1:9999",
        ENABLED_MODULES: "admin",
        PORT: 9999,
      },
    });
    expect(opened.env.APP_URL).toBe("http://127.0.0.1:9999");
    expect(opened.env.ENABLED_MODULES).toBe("admin");
    expect(opened.env.PORT).toBe(9999);
    expect(opened.env.DEFAULT_SHARD).toBe("shard-0");
    await opened.dispose();

    initTestRuntime(urls, { APP_URL: "http://127.0.0.1:9876" });
    expect(env.APP_URL).toBe("http://127.0.0.1:9876");
    const spread = { ...env, ENABLED_MODULES: "campaigns" };
    expect(spread.APP_URL).toBe("http://127.0.0.1:9876");
    expect(spread.ENABLED_MODULES).toBe("campaigns");
    expect(spread.CONTROL_DB).toBe(env.CONTROL_DB);
    await databaseTestRuntime.dispose();
  });
});
