import type { EventEmitter } from "node:events";
import { Client, Pool } from "pg";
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
): { readonly pool: Pool; readonly clientEmitter: EventEmitter } {
  // Real pg objects that never connect: only the calls a transaction makes are replaced.
  const client = Object.assign(new Client(), { query, release });
  const pool = Object.assign(new Pool(), { connect: async () => client });
  return { pool, clientEmitter: client };
}

describe("Postgres DatabaseBinding.transaction", () => {
  it("preserves the original error, and closes the connection and says so when ROLLBACK fails", async () => {
    const originalError = new Error("action failure");
    const rollbackError = new Error("connection broken during rollback");
    const release = vi.fn();
    const log = vi.fn();
    const query = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK") throw rollbackError;
      return { rows: [], rowCount: 0 };
    });
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool, log);

    await expect(
      binding.transaction(async () => {
        throw originalError;
      }),
    ).rejects.toBe(originalError);

    expect(query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL SERIALIZABLE");
    expect(query).toHaveBeenCalledWith("ROLLBACK");
    expect(release).toHaveBeenCalledWith(rollbackError);
    expect(log).toHaveBeenCalledOnce();
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("releases the connection cleanly without destroying it when ROLLBACK succeeds", async () => {
    const originalError = new Error("constraint violation");
    const release = vi.fn();
    const log = vi.fn();
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool, log);

    await expect(
      binding.transaction(async () => {
        throw originalError;
      }),
    ).rejects.toBe(originalError);

    expect(release).toHaveBeenCalledWith(undefined);
    expect(log).not.toHaveBeenCalled();
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("waits longer before each retry of a collided transaction, without holding its connection", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    try {
      const release = vi.fn();
      const { pool } = makeFakePool(
        async () => ({ rows: [], rowCount: 0 }),
        release,
      );
      const collision = Object.assign(new Error("could not serialize access"), {
        code: "40001",
      });
      const action = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(collision)
        .mockRejectedValueOnce(collision)
        .mockResolvedValue("ok");

      const result = new DatabaseBinding(pool).transaction(action);
      await vi.advanceTimersByTimeAsync(4);
      expect(action).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(action).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(9);
      expect(action).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toBe("ok");
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("gives up on a transaction that keeps colliding", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { pool } = makeFakePool(
        async () => ({ rows: [], rowCount: 0 }),
        vi.fn(),
      );
      const collision = Object.assign(new Error("deadlock detected"), {
        code: "40P01",
      });
      const action = vi.fn(async () => {
        throw collision;
      });
      await expect(
        new DatabaseBinding(pool).transaction(action),
      ).rejects.toBe(collision);
      expect(action).toHaveBeenCalledTimes(21);
    } finally {
      random.mockRestore();
    }
  });

  it("handles checked-out client 'error' events without crashing Node, destroys the client and says so", async () => {
    const lost = new Error("terminating connection");
    const release = vi.fn();
    const log = vi.fn();
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool, log);

    const result = await binding.transaction(async () => {
      clientEmitter.emit("error", lost);
      return "ok";
    });

    expect(result).toBe("ok");
    expect(release).toHaveBeenCalledWith(lost);
    expect(log).toHaveBeenCalledOnce();
    expect(clientEmitter.listenerCount("error")).toBe(0);
  });

  it("says once why it lost a connection, also when the action and ROLLBACK fail because of it", async () => {
    const lost = new Error("socket reset");
    const actionError = new Error("query interrupted");
    const release = vi.fn();
    const log = vi.fn();
    const query = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK") throw new Error("Client is not queryable");
      return { rows: [], rowCount: 0 };
    });
    const { pool, clientEmitter } = makeFakePool(query, release);
    const binding = new DatabaseBinding(pool, log);

    await expect(
      binding.transaction(async () => {
        clientEmitter.emit("error", lost);
        throw actionError;
      }),
    ).rejects.toBe(actionError);

    expect(release).toHaveBeenCalledWith(lost);
    expect(log).toHaveBeenCalledOnce();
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
