import { EventEmitter } from "node:events";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  DatabaseBinding,
  normalizeDatabaseUrlKey,
  openDatabaseBindings,
  parseNumeric,
} from "./driver";

function makeFakePool(
  query: (sql: string) => Promise<{ rows: never[]; rowCount: number }>,
  release: (destroy?: boolean) => void,
  emitter: EventEmitter = new EventEmitter(),
): { readonly pool: Pool; readonly clientEmitter: EventEmitter } {
  const fakeClient = new Proxy(emitter as EventEmitter & PoolClient, {
    get: (target, prop) => {
      if (prop === "query") return query;
      if (prop === "release") return release;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const on = vi.fn();
  const connect = vi.fn(async () => fakeClient);
  const pool = new Proxy({} as Pool, {
    get: (_target, prop) =>
      prop === "on" ? on : prop === "connect" ? connect : undefined,
  });
  return { pool, clientEmitter: emitter };
}

describe("Postgres DatabaseBinding.transaction", () => {
  it("preserves the original error and destroys the pooled connection when ROLLBACK fails", async () => {
    const originalError = new Error("action failure");
    const release = vi.fn();
    const query = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK")
        throw new Error("connection broken during rollback");
      return { rows: [], rowCount: 0 };
    });
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool);

    await expect(
      binding.transaction(async () => {
        throw originalError;
      }),
    ).rejects.toBe(originalError);

    expect(query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL SERIALIZABLE");
    expect(query).toHaveBeenCalledWith("ROLLBACK");
    expect(release).toHaveBeenCalledWith(true);
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("releases the connection cleanly without destroying it when ROLLBACK succeeds", async () => {
    const originalError = new Error("constraint violation");
    const release = vi.fn();
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool);

    await expect(
      binding.transaction(async () => {
        throw originalError;
      }),
    ).rejects.toBe(originalError);

    expect(release).toHaveBeenCalledWith(false);
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("handles checked-out client 'error' events without crashing Node and destroys the client", async () => {
    const release = vi.fn();
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool);

    const result = await binding.transaction(async () => {
      clientEmitter.emit("error", new Error("terminating connection"));
      return "ok";
    });

    expect(result).toBe("ok");
    expect(release).toHaveBeenCalledWith(true);
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("destroys the checked-out client and removes listener when 'error' fires and action fails", async () => {
    const actionError = new Error("query interrupted");
    const release = vi.fn();
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool);

    await expect(
      binding.transaction(async () => {
        clientEmitter.emit("error", new Error("socket reset"));
        throw actionError;
      }),
    ).rejects.toBe(actionError);

    expect(release).toHaveBeenCalledWith(true);
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("parses exact safe integer NUMERIC values while preserving decimals as strings", () => {
    expect(parseNumeric("50")).toBe(50);
    expect(parseNumeric("-100")).toBe(-100);
    expect(parseNumeric("12.34")).toBe("12.34");
    expect(parseNumeric("99999999999999999999")).toBe("99999999999999999999");
  });

  it("normalizes Postgres URLs so equivalent physical databases reuse one pool", async () => {
    expect(
      normalizeDatabaseUrlKey("postgres://postgres:postgres@127.0.0.1/app"),
    ).toBe(
      normalizeDatabaseUrlKey(
        "postgresql://postgres:postgres@127.0.0.1:5432/app",
      ),
    );
    expect(
      normalizeDatabaseUrlKey(
        "postgres://postgres:postgres@127.0.0.1:5432/app?b=2&a=1",
      ),
    ).toBe(
      normalizeDatabaseUrlKey(
        "postgres://postgres:postgres@127.0.0.1/app?a=1&b=2",
      ),
    );

    const opened = openDatabaseBindings({
      CONTROL_DB: "postgres://postgres:postgres@127.0.0.1/app",
      SHARD_0: "postgres://postgres:postgres@127.0.0.1:5432/app",
      SHARD_1: "postgresql://postgres:postgres@127.0.0.1/app",
    });
    try {
      expect(opened.env.CONTROL_DB).toBe(opened.env.SHARD_0);
      expect(opened.env.SHARD_0).toBe(opened.env.SHARD_1);
    } finally {
      await opened.dispose();
    }

    const distinct = openDatabaseBindings({
      CONTROL_DB:
        "postgres://postgres:postgres@127.0.0.1:5432/app?options=-c%20search_path%3Ds0",
      SHARD_0:
        "postgres://postgres:postgres@127.0.0.1:5432/app?options=-c%20search_path%3Ds1",
      SHARD_1: "postgres://postgres:postgres@127.0.0.1:5433/app",
    });
    try {
      expect(distinct.env.CONTROL_DB).not.toBe(distinct.env.SHARD_0);
      expect(distinct.env.SHARD_0).not.toBe(distinct.env.SHARD_1);
    } finally {
      await distinct.dispose();
    }
  });
});
