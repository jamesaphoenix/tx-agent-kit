import { Credits, Metering } from "@domains/credits";
import { NativeJobs } from "@domains/native-jobs";
import { Outbox } from "@domains/outbox";
import {
  Database,
  dbLayer,
  failure,
  nativeResumeEventId,
  provideScoped,
  type DatabaseBinding,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { NativeTenantServices } from "../platform/layers";
import {
  approveNativeBudget,
  reconcileNativeUsage,
  rejectNativeBudget,
} from "./metered-jobs";
import { pricingPolicy } from "./pricing";

const tenantId = `native-credits-${crypto.randomUUID()}`;
type Statement = ReturnType<DatabaseBinding["prepare"]>;

/** Fails the next `batch` once `armed.fail` is set, as a dropped connection would. */
const flakyBatch = (database: DatabaseBinding, armed: { fail: boolean }) =>
  new Proxy(database, {
    get(target, property) {
      if (property === "batch")
        return (...statements: Parameters<DatabaseBinding["batch"]>) => {
          if (!armed.fail) return target.batch(...statements);
          armed.fail = false;
          return Promise.reject(new Error("Network connection lost."));
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

/** Runs `hook` just before any matching statement executes, to land a racing write in between. */
const beforeRun = (
  database: DatabaseBinding,
  matches: (query: string) => boolean,
  hook: () => Promise<void>,
) => {
  const delayed = (statement: Statement): Statement =>
    new Proxy(statement, {
      get(target, property) {
        if (property === "bind")
          return (...values: Parameters<Statement["bind"]>) =>
            delayed(target.bind(...values));
        if (property === "run")
          return async () => {
            await hook();
            return target.run();
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(database, {
    get(target, property) {
      if (property === "prepare")
        return (query: string) =>
          matches(query) ? delayed(target.prepare(query)) : target.prepare(query);
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

type NativeServices = Layer.Success<typeof NativeTenantServices>;

const run = <A>(
  program: Effect.Effect<A, DomainError, NativeServices>,
  change: (database: DatabaseBinding) => DatabaseBinding = (database) => database,
) =>
  Effect.runPromise(
    provideScoped(
      program,
      NativeTenantServices.pipe(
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
    ).pipe(Effect.result),
  );

const errorCode = <A>(
  result: Awaited<ReturnType<typeof run<A>>>,
): DomainError["code"] | "success" =>
  result._tag === "Failure" ? result.failure.code : "success";

let sequence = 0;
const uniqueId = (prefix: string) => `${prefix}-${++sequence}`;

const grant = (amount: number) =>
  run(Credits.use((credits) => credits.grant(uniqueId("grant"), amount)));

describe("credit reservations", () => {
  it("reports a dropped connection as unavailable, not as a conflict", async () => {
    await grant(100);
    const armed = { fail: true };
    const result = await run(
      Credits.use((credits) =>
        credits.reserveInternal(uniqueId("job"), 10, "native:rendering:x"),
      ),
      (database) => flakyBatch(database, armed),
    );
    expect(errorCode(result)).toBe("unavailable");
  });

  it("still reports insufficient credits as a conflict", async () => {
    const result = await run(
      Credits.use((credits) =>
        credits.reserveInternal(uniqueId("job"), 1_000_000, "native:rendering:x"),
      ),
    );
    expect(errorCode(result)).toBe("conflict");
  });
});

const openMeteredJob = (budgetCredits: number) =>
  Effect.gen(function* () {
    const nativeJobs = yield* NativeJobs;
    const metering = yield* Metering;
    const policy = pricingPolicy("standard-v1");
    if (!policy) return yield* failure("invalid", "Missing test pricing policy");
    const id = uniqueId("metered");
    const deadlineAt = Date.now() + 3_600_000;
    yield* nativeJobs.request({
      id,
      target: "rendering",
      kind: "render",
      input: {},
      deadlineAt,
      billing: {
        mode: "metered",
        budgetCredits,
        pricingPolicyId: policy.id,
      },
    });
    yield* metering.open(id, budgetCredits, policy, deadlineAt);
    yield* nativeJobs.ready(id);
    return id;
  });

const resumeEvent = (jobId: string, reference: string) =>
  Effect.gen(function* () {
    const eventId = yield* Effect.promise(() =>
      nativeResumeEventId(tenantId, jobId, reference),
    );
    const [event] = yield* Outbox.use((outbox) => outbox.get(eventId));
    return event ?? null;
  });

describe("metered budget approval", () => {
  it("emits no resume event for a job that never paused", async () => {
    await grant(100);
    const result = await run(
      Effect.gen(function* () {
        const jobId = yield* openMeteredJob(10);
        yield* NativeJobs.use((jobs) => jobs.resume(jobId, "stray"));
        return yield* resumeEvent(jobId, "stray");
      }),
    );
    expect(result._tag === "Success" ? result.success : "failed").toBeNull();
  });

  it("refuses an approval that lands between the budget request and the job pause", async () => {
    await grant(100);
    const result = await run(
      Effect.gen(function* () {
        const metering = yield* Metering;
        const nativeJobs = yield* NativeJobs;
        const jobId = yield* openMeteredJob(10);
        const request = yield* metering.requestIncrease(jobId, 15);
        const early = yield* Effect.result(
          approveNativeBudget({
            jobId,
            requestId: request.id,
            expectedRevision: request.expectedRevision,
            newBudgetCredits: 15,
            actorId: "admin",
          }),
        );
        yield* nativeJobs.checkpoint(jobId, { step: 1 }, true);
        const approved = yield* approveNativeBudget({
          jobId,
          requestId: request.id,
          expectedRevision: request.expectedRevision,
          newBudgetCredits: 15,
          actorId: "admin",
        });
        return {
          early: early._tag === "Failure" ? early.failure.code : "approved",
          budget: approved.status,
          job: (yield* nativeJobs.get(jobId)).status,
          resumeEvent: (yield* resumeEvent(jobId, request.id))?.type,
        };
      }),
    );
    expect(result._tag === "Success" ? result.success : result.failure).toEqual({
      early: "conflict",
      budget: "active",
      job: "ready",
      resumeEvent: "native.resumed",
    });
  });
});

const pauseForIncrease = (jobId: string, newBudgetCredits: number) =>
  Effect.gen(function* () {
    const request = yield* Metering.use((metering) =>
      metering.requestIncrease(jobId, newBudgetCredits),
    );
    yield* NativeJobs.use((jobs) => jobs.checkpoint(jobId, { step: 1 }, true));
    return request;
  });

describe("metered budget rejection", () => {
  it("does not cancel a job whose request was approved while the rejection was in flight", async () => {
    await grant(100);
    const paused = await run(
      Effect.gen(function* () {
        const jobId = yield* openMeteredJob(10);
        const request = yield* pauseForIncrease(jobId, 15);
        return { jobId, request };
      }),
    );
    if (paused._tag === "Failure") throw paused.failure;
    const { jobId, request } = paused.success;
    const approval = {
      jobId,
      requestId: request.id,
      expectedRevision: request.expectedRevision,
      newBudgetCredits: 15,
      actorId: "approver",
    };
    const rejected = await run(
      rejectNativeBudget({ ...approval, actorId: "rejecter" }),
      (database) =>
        beforeRun(
          database,
          (query) => query.includes("status='rejected'"),
          async () => {
            await run(approveNativeBudget(approval));
          },
        ),
    );
    const job = await run(NativeJobs.use((jobs) => jobs.get(jobId)));
    expect(errorCode(rejected)).toBe("conflict");
    expect(job._tag === "Success" ? job.success.status : "missing").toBe("ready");
  });
});

const startAction = (jobId: string, actionId: string) =>
  Effect.gen(function* () {
    const metering = yield* Metering;
    yield* metering.allocate(jobId, actionId, "provider.call", 5);
    return yield* metering.claim(jobId, actionId);
  });

describe("metered usage reconciliation", () => {
  it("refuses to price a provider call that is still running", async () => {
    await grant(100);
    const result = await run(
      Effect.gen(function* () {
        const jobId = yield* openMeteredJob(10);
        const claim = yield* startAction(jobId, "call-1");
        const reconciled = yield* Effect.result(
          reconcileNativeUsage({
            jobId,
            actionId: "call-1",
            actualCredits: 0,
            evidence: "customer says free",
            actorId: "tenant-admin",
          }),
        );
        const recorded = yield* Metering.use((metering) =>
          metering.record(jobId, "call-1", claim.claimToken, {
            credits: 0,
            providerReference: "provider-1",
            providerCostUsd: "0",
            result: { ok: true },
          }),
        );
        return {
          reconciled:
            reconciled._tag === "Failure" ? reconciled.failure.code : "priced",
          recordedBy: recorded.providerReference,
        };
      }),
    );
    expect(result._tag === "Success" ? result.success : result.failure).toEqual({
      reconciled: "conflict",
      recordedBy: "provider-1",
    });
  });

  it("reconciles a call interrupted by the end of its job", async () => {
    await grant(100);
    const result = await run(
      Effect.gen(function* () {
        const jobId = yield* openMeteredJob(10);
        yield* startAction(jobId, "call-1");
        yield* NativeJobs.use((jobs) => jobs.cancel(jobId));
        const budget = yield* reconcileNativeUsage({
          jobId,
          actionId: "call-1",
          actualCredits: 3,
          evidence: "provider invoice 42",
          actorId: "operator",
        });
        return budget.status;
      }),
    );
    expect(result._tag === "Success" ? result.success : result.failure).toBe(
      "closed",
    );
  });
});

describe("metered budget close", () => {
  it("releases a budget increase hold whose funding was never written", async () => {
    await grant(100);
    const result = await run(
      Effect.gen(function* () {
        const credits = yield* Credits;
        const before = (yield* credits.account()).balance;
        const jobId = yield* openMeteredJob(10);
        const request = yield* pauseForIncrease(jobId, 15);
        // approve() reserves the increase and then writes its funding in a second batch.
        // A crash in between leaves only the hold.
        yield* credits.reserveInternal(
          `${jobId}:budget:${request.id}`,
          5,
          "native:budget-increase",
          3_600_000,
        );
        yield* NativeJobs.use((jobs) => jobs.cancel(jobId));
        yield* Metering.use((metering) => metering.close(jobId));
        return { before, after: (yield* credits.account()).balance };
      }),
    );
    if (result._tag === "Failure") throw result.failure;
    expect(result.success.after).toBe(result.success.before);
  });
});
