import { dbLayer } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { Metering } from "./metering";
import { Credits } from "./service";

/** A tenant with a purchase, a partial refund, a settled hold and a recorded metered action. */
const tenantWithHistory = async () => {
  const tenantId = crypto.randomUUID();
  const job = crypto.randomUUID();
  await Effect.runPromise(
    Effect.gen(function* () {
      const credits = yield* Credits;
      yield* credits.grant("purchase", 100);
      yield* credits.refund(`refund:${tenantId}`, "purchase", 10);
      yield* credits.reserve("hold", 5, "agent");
      yield* credits.commit("hold", 5);

      const metering = yield* Metering;
      yield* metering.open(
        job,
        10,
        { id: "test-v1", creditsPerUsd: "100", markupBasisPoints: 10000 },
        Date.now() + 60_000,
      );
      const request = yield* metering.requestIncrease(job, 20);
      yield* metering.approve({
        jobId: job,
        id: request.id,
        expectedRevision: 0,
        newBudgetCredits: 20,
        actorId: "admin",
      });
      yield* metering.allocate(job, "call", "model", 5);
      const action = yield* metering.claim(job, "call");
      yield* metering.record(job, "call", action.claimToken, {
        credits: 5,
        providerReference: "provider-call",
        providerCostUsd: "0.05",
        result: { ok: true },
      });
    }).pipe(
      Effect.provide(
        Metering.Live.pipe(
          Layer.provideMerge(Credits.Live),
          Layer.provide(dbLayer(env.CONTROL_DB, env.SHARD_0, tenantId)),
        ),
      ),
    ),
  );
  return {
    sql: (statement: string) =>
      env.SHARD_0.prepare(`${statement} WHERE tenant_id = ?`).bind(tenantId),
  };
};

it.each([
  "credit_ledger",
  "credit_reversals",
  "usage_records",
  "budget_fundings",
  "budget_requests",
  "metered_actions",
])("never changes or deletes a finished row of %s", async (table) => {
  const { sql } = await tenantWithHistory();
  const history = await sql(`SELECT * FROM ${table}`).all();
  expect(history.results).not.toEqual([]);

  await expect(sql(`UPDATE ${table} SET created_at = 0`).run()).rejects.toThrow(
    "immutable",
  );
  await expect(sql(`DELETE FROM ${table}`).run()).rejects.toThrow("immutable");
  expect((await sql(`SELECT * FROM ${table}`).all()).results).toEqual(
    history.results,
  );
});

it("never changes the price or deadline that a job started with", async () => {
  const { sql } = await tenantWithHistory();

  await expect(
    sql("UPDATE job_budgets SET deadline_at = 0").run(),
  ).rejects.toThrow("immutable");
});
