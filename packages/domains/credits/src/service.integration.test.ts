import { Credits } from "@domains/credits";
import { Database, dbLayer, type DatabaseBinding } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
const run = <A, E>(
  tenantId: string,
  fn: (s: typeof Credits.Service) => Effect.Effect<A, E>,
  change: (database: DatabaseBinding) => DatabaseBinding = (database) => database,
) =>
  Effect.runPromise(
    Effect.flatMap(Credits, fn).pipe(
      Effect.provide(
        Credits.Live.pipe(
          Layer.provide(
            Layer.effect(
              Database,
              Effect.map(Database, (database) => ({
                ...database,
                tenant: change(database.tenant),
              })),
            ),
          ),
          Layer.provide(dbLayer(env.CONTROL_DB, env.SHARD_0, tenantId)),
        ),
      ),
    ),
  );
const tenant = () => crypto.randomUUID();
/** A database that loses its connection in every batch. */
const interrupted = (database: DatabaseBinding) =>
  new Proxy(database, {
    get: (target, property) => {
      if (property === "batch")
        return () => Promise.reject(new Error("Connection lost"));
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
describe("credits on the selected database", () => {
  it("tells a refusal of the database from a failure, and keeps the failure", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 10));
    const reserve = (amount: number) => (s: typeof Credits.Service) =>
      Effect.flip(s.reserve(id, amount, "test"));

    expect(await run(id, reserve(20))).toMatchObject({
      code: "conflict",
      message: "Insufficient credits, frozen account or spend cap",
    });
    expect(
      await run(id, reserve(5), interrupted),
    ).toMatchObject({
      code: "unavailable",
      cause: { message: "Connection lost" },
    });
  });
  it("prevents concurrent overspend and balances every successful hold", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 100));
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        run(id, (s) => s.reserve(`${id}:${i}`, 10, "test")),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    expect((await run(id, (s) => s.account())).balance).toBe(0);
    expect(
      (await run(id, (s) => s.ledgerPage())).items.reduce(
        (sum, row) => sum + row.amount,
        0,
      ),
    ).toBe(0);
  });
  it("settles and releases once, with paired immutable usage", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 100));
    await run(id, (s) => s.reserve(id, 40, "generation"));
    await Promise.all([
      run(id, (s) => s.commit(id, 25)),
      run(id, (s) => s.commit(id, 25)),
    ]);
    expect((await run(id, (s) => s.account())).balance).toBe(75);
    expect((await run(id, (s) => s.usagePage())).items).toHaveLength(1);
    await expect(run(id, (s) => s.commit(id, 30))).rejects.toThrow();
    await expect(run(id, (s) => s.release(id))).rejects.toThrow();
    await expect(
      env.SHARD_0.prepare("DELETE FROM credit_ledger WHERE tenant_id = ?")
        .bind(id)
        .run(),
    ).rejects.toThrow();
    await expect(
      env.SHARD_0.prepare(
        "UPDATE usage_records SET amount = 0 WHERE tenant_id = ?",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow();
  });
  it("rolls back the ledger debit when a monthly spend cap rejects the hold", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 100));
    await run(id, (s) => s.setSpendCap(15));
    await expect(run(id, (s) => s.reserve(id, 20, "test"))).rejects.toThrow();
    expect((await run(id, (s) => s.account())).balance).toBe(100);
    expect((await run(id, (s) => s.ledgerPage())).items).toHaveLength(1);
  });
  it("rejects reused idempotency keys with different amounts and freezes debits", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 100));
    await run(id, (s) => s.grant("seed", 100));
    await expect(run(id, (s) => s.grant("seed", 200))).rejects.toThrow();
    expect((await run(id, (s) => s.account())).balance).toBe(100);
    await run(id, (s) => s.settleDebt(true));
    await expect(run(id, (s) => s.reserve(id, 10, "test"))).rejects.toThrow();
  });
  it("adds up all usage, not only the rows that fit on one page", async () => {
    const id = tenant();
    await run(id, (s) => s.grant("seed", 100));
    expect(await run(id, (s) => s.usedCredits())).toBe(0);
    for (const action of Array.from({ length: 30 }, () => crypto.randomUUID())) {
      await run(id, (s) => s.reserve(action, 3, "test"));
      await run(id, (s) => s.commit(action, 2));
    }
    expect((await run(id, (s) => s.usagePage())).nextCursor).not.toBeNull();
    expect(await run(id, (s) => s.usedCredits())).toBe(60);
  });
  it("never reads or settles another tenant reservation on the same shard", async () => {
    const a = tenant(),
      b = tenant();
    await run(a, (s) => s.grant("seed", 100));
    await run(a, (s) => s.reserve(a, 30, "test"));
    await expect(run(b, (s) => s.release(a))).rejects.toThrow();
    expect((await run(b, (s) => s.account())).balance).toBe(0);
    expect((await run(b, (s) => s.ledgerPage())).items).toEqual([]);
    expect((await run(a, (s) => s.account())).balance).toBe(70);
  });

  it("blocks public reserve/commit/release on native reservations while allowing internal lifecycle", async () => {
    const id = tenant();
    const resId = crypto.randomUUID();
    await run(id, (s) => s.grant("seed", 100));

    await expect(
      run(id, (s) => s.reserve(resId, 40, "native:rendering:smoke")),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await run(id, (s) => s.account())).balance).toBe(100);

    await run(id, (s) => s.reserveInternal(resId, 40, "native:rendering:smoke"));

    await expect(run(id, (s) => s.release(resId))).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(run(id, (s) => s.commit(resId, 0))).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await run(id, (s) => s.account())).balance).toBe(60);

    await run(id, (s) => s.commitInternal(resId, 40));
    expect((await run(id, (s) => s.account())).balance).toBe(60);
    expect((await run(id, (s) => s.usagePage())).items).toHaveLength(1);
  });

  it("prevents short-TTL hijack on existing holds and guards releaseExpiredInternal atomically", async () => {
    const id = tenant();
    const shortId = crypto.randomUUID();
    const internalId = crypto.randomUUID();
    const expiredCustomId = crypto.randomUUID();
    await run(id, (s) => s.grant("seed", 200));

    // Short-TTL hold cannot be reused by a public caller requesting a longer TTL.
    await run(id, (s) => s.reserve(shortId, 20, "custom:work", 1000));
    await expect(
      run(id, (s) => s.reserve(shortId, 20, "custom:work", 300000)),
    ).rejects.toMatchObject({ code: "conflict" });

    // Internal caller extends an existing matching held reservation safely.
    const first = await run(id, (s) =>
      s.reserveInternal(internalId, 30, "native:rendering:smoke", 1000),
    );
    const extended = await run(id, (s) =>
      s.reserveInternal(internalId, 30, "native:rendering:smoke", 300000),
    );
    expect(extended.expiresAt).toBeGreaterThan(first.expiresAt);

    // Force both reservations past expiry and confirm releaseExpiredInternal skips native:*
    // while atomically releasing expired custom holds.
    await run(id, (s) => s.reserve(expiredCustomId, 25, "custom:abandoned", 1000));
    const past = Date.now() - 60_000;
    await env.SHARD_0.prepare(
      "UPDATE credit_reservations SET expires_at = ? WHERE tenant_id = ? AND id IN (?, ?)",
    )
      .bind(past, id, internalId, expiredCustomId)
      .run();

    const nativeRelease = await run(id, (s) =>
      s.releaseExpiredInternal(internalId, Date.now()),
    );
    expect(nativeRelease).toEqual({ released: false });

    const customRelease = await run(id, (s) =>
      s.releaseExpiredInternal(expiredCustomId, Date.now()),
    );
    expect(customRelease).toEqual({ released: true });
    // Balance: 200 - 20 (shortId) - 30 (internalId) = 150 (expiredCustomId refunded)
    expect((await run(id, (s) => s.account())).balance).toBe(150);
  });

  it("allows settling an already-held reservation after spendCap is lowered, while still blocking new holds", async () => {
    const id = tenant();
    const heldId = crypto.randomUUID();
    const newId = crypto.randomUUID();
    await run(id, (s) => s.grant("seed", 1000));
    await run(id, (s) =>
      s.reserveInternal(heldId, 500, "native:rendering:smoke"),
    );
    await run(id, (s) => s.setSpendCap(1));

    // Lowered spendCap must not block committing already-held credits.
    const settled = await run(id, (s) => s.commitInternal(heldId, 500));
    expect(settled.balance).toBe(500);
    expect((await run(id, (s) => s.usagePage())).items).toMatchObject([{ amount: 500 }]);

    // New holds exceeding the lowered spendCap must still be rejected.
    await expect(run(id, (s) => s.reserve(newId, 10, "test"))).rejects.toThrow();
  });
});
