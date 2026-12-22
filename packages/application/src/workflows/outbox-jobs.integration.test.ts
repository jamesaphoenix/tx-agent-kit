import { Credits } from "@domains/credits";
import { NativeJobs } from "@domains/native-jobs";
import { domainEvents } from "@domains/outbox/schema";
import { createDomainEventsFactory } from "@domains/outbox/testing";
import {
  connect,
  failure,
  nativeEventId,
  run,
  type DatabaseBinding,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { eq } from "drizzle-orm";
import { Effect, type Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { inTenant } from "../platform/context";
import { NativeTenantServices } from "../platform/layers";
import type { NativeDispatch } from "./native-jobs";
import { deliverTemporalEvents, deliverWorkerEvents } from "./outbox-jobs";

const DAY_MS = 24 * 60 * 60 * 1000;
const testEnv = { ...env, TEMPORAL_ENABLED: "true" };

afterEach(() => {
  vi.restoreAllMocks();
});

/** An organization with 50 credits that asks for a job costing 3. */
const fixture = async () => {
  const app = createApplication(testEnv);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Owner",
      email: `${crypto.randomUUID()}@example.test`,
      password: "outbox-jobs-password-123",
    },
  });
  const { id: tenantId } = await run(
    app.execute(
      "createOrganization",
      { name: "Outbox", slug: crypto.randomUUID() },
      {
        userId: login.user.id,
        headers: new Headers({ authorization: `Bearer ${login.token}` }),
      },
    ),
  );
  const inOrganization = <A>(
    program: Effect.Effect<
      A,
      DomainError,
      Layer.Success<typeof NativeTenantServices>
    >,
  ) => run(inTenant(testEnv, tenantId, program, NativeTenantServices));
  const jobId = crypto.randomUUID();
  await inOrganization(
    Effect.gen(function* () {
      yield* Credits.use((credits) => credits.grant("fixture", 50));
      yield* NativeJobs.use((jobs) =>
        jobs.request({
          id: jobId,
          target: "rendering",
          kind: "smoke",
          input: {},
          credits: 3,
          deadlineAt: Date.now() + 60_000,
        }),
      );
    }),
  );
  return { tenantId, jobId, inOrganization };
};

/** Collects what was handed to Temporal for one organization. Tests share a database. */
const temporal = (
  tenantId: string,
  answer: Effect.Effect<void, DomainError> = Effect.void,
) => {
  const dispatched: NativeDispatch[] = [];
  const deliver = (database = env.SHARD_0, target = testEnv) =>
    run(
      deliverTemporalEvents(target, database, (message, dispatch) => {
        if (message.tenantId !== tenantId) return Effect.void;
        dispatched.push(dispatch);
        return answer;
      }),
    );
  return { dispatched, deliver };
};

const addEvent = async (
  database: DatabaseBinding,
  event: { tenantId: string; type: string; jobId: string; age?: number },
) => {
  const id = crypto.randomUUID();
  await connect(database)
    .insert(domainEvents)
    .values(
      createDomainEventsFactory({
        id,
        tenantId: event.tenantId,
        type: event.type,
        payload: { jobId: event.jobId },
        createdAt: Date.now() - (event.age ?? 0),
      }),
    );
  return id;
};

const isPublished = async (eventId: string) => {
  const [event] = await connect(env.SHARD_0)
    .select()
    .from(domainEvents)
    .where(eq(domainEvents.id, eventId));
  return event.publishedAt !== null;
};

it("takes a job from its request to its bill, through the worker and Temporal", async () => {
  const { tenantId, jobId, inOrganization } = await fixture();
  const state = () =>
    inOrganization(
      Effect.gen(function* () {
        const job = yield* NativeJobs.use((jobs) => jobs.get(jobId));
        const { balance } = yield* Credits.use((credits) => credits.account());
        const usage = yield* Credits.use((credits) => credits.usagePage());
        return { status: job.status, balance, charges: usage.items.length };
      }),
    );
  const { dispatched, deliver } = temporal(tenantId);
  const deliverToWorker = () =>
    run(deliverWorkerEvents(testEnv, env.SHARD_0, tenantId));

  await deliver();
  expect(dispatched).toEqual([]);

  expect((await deliverToWorker()).failed).toBe(0);
  expect(await state()).toEqual({ status: "ready", balance: 47, charges: 0 });

  await deliver();
  await deliver();
  expect(dispatched.map(({ event, job }) => [event.type, job.id])).toEqual([
    ["native.requested", jobId],
  ]);

  await inOrganization(
    NativeJobs.use((jobs) => jobs.complete(jobId, "succeeded", {})),
  );
  expect(await deliverToWorker()).toEqual({ delivered: 1, failed: 0 });
  expect(await state()).toEqual({
    status: "succeeded",
    balance: 47,
    charges: 1,
  });
  for (const kind of ["created", "requested", "completed"] as const)
    expect(await isPublished(nativeEventId(kind, tenantId, jobId))).toBe(true);
});

it("tries again later when Temporal does not take an event", async () => {
  const { tenantId, jobId } = await fixture();
  await run(deliverWorkerEvents(testEnv, env.SHARD_0, tenantId));
  const { dispatched, deliver } = temporal(
    tenantId,
    Effect.fail(failure("unavailable", "Temporal is down")),
  );
  await deliver();
  await deliver();
  expect(dispatched).toHaveLength(1);
  expect(await isPublished(nativeEventId("requested", tenantId, jobId))).toBe(
    false,
  );
});

it("starts nothing for an organization that lives in another database", async () => {
  const { tenantId, jobId } = await fixture();
  await addEvent(env.SHARD_1, { tenantId, jobId, type: "native.requested" });
  const { dispatched, deliver } = temporal(tenantId);
  expect((await deliver(env.SHARD_1)).failed).toBe(1);
  expect(dispatched).toEqual([]);
});

it("tells Sentry about an event it gave up on, and not about one it will try again", async () => {
  const tenantId = `missing-${crypto.randomUUID()}`;
  for (const type of ["native.job.created", "native.requested"])
    for (const age of [6 * DAY_MS, DAY_MS])
      await addEvent(env.SHARD_0, { tenantId, type, jobId: "missing", age });
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  const reporting = { ...testEnv, SENTRY_DSN: TEST_SENTRY_DSN };

  for (let round = 0; round < 2; round++) {
    await run(deliverWorkerEvents(reporting, env.SHARD_0, tenantId));
    await temporal(tenantId).deliver(env.SHARD_0, reporting);
  }
  expect(sentryReports(transport.mock.calls)).toEqual(
    ["native.job.created", "native.requested"].map((event) => ({
      type: "EventDeliveryFailed",
      value: "An outbox event failed for five days and will not be tried again",
      environment: "local",
      tags: { event, code: "unavailable" },
    })),
  );
});
