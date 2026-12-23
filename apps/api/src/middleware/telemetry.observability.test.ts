import {
  createApplication,
  executeNativeMeter,
  loadNativeDispatch,
  nativeJob,
  prepareNativeJob,
  resolveTenant,
  settleNativeJob,
} from "@tx-agent-kit/application";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import {
  closeTelemetry,
  continueTrace,
  currentTrace,
  observe,
  run,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { env, offlineDatabase } from "@tx-agent-kit/runtime/testing";
import { Effect, Schema } from "effect";
import { assert, expect, it } from "vitest";
import { createApiFetchHandler } from "../router";

const Span = Schema.Struct({
  spanID: Schema.String,
  operationName: Schema.String,
  tags: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Json })),
  references: Schema.Array(
    Schema.Struct({ spanID: Schema.String, refType: Schema.String }),
  ),
});
const TraceResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ traceID: Schema.String, spans: Schema.Array(Span) }),
  ),
});
const PromResponse = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({ value: Schema.Tuple([Schema.Number, Schema.String]) }),
    ),
  }),
});
const LokiResponse = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        stream: Schema.Record(Schema.String, Schema.String),
        values: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
      }),
    ),
  }),
});

const decodeUrls = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      collector: Schema.String,
      jaeger: Schema.String,
      prometheus: Schema.String,
      loki: Schema.String,
    }),
  ),
);

it("correlates HTTP input, authentication, domain and early infrastructure failures without exporting inputs", async () => {
  const urls = decodeUrls(process.env.OTEL_TEST_URLS);
  const testEnv = {
    ...env,
    OTEL_EXPORTER_OTLP_ENDPOINT: urls.collector,
    OTEL_SERVICE_NAME: "tx-observability-adversarial",
  };
  const app = createApplication(testEnv);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Adversarial",
      password: "local-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const tenant = await run(
    app.execute(
      "createOrganization",
      { name: "Adversarial", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const cases = [
    { path: "/api/modules", status: 200 },
    { path: "/api/organizations", status: 401 },
    {
      path: "/api/organizations",
      status: 400,
      body: {
        name: { password: "private-http-input-sentinel" },
        slug: "adversarial",
      },
      authenticated: true,
    },
    {
      path: `/api/organizations/${tenant.id}/workspaces/missing`,
      status: 404,
      authenticated: true,
    },
    { path: "/api/organizations", status: 503, authenticated: true, outage: true },
  ];
  for (const scenario of cases) {
    const handler = createApiFetchHandler(
      scenario.outage ? { ...testEnv, CONTROL_DB: offlineDatabase() } : testEnv,
    );
    const response = await handler(
      new Request(`http://localhost:3310${scenario.path}`, {
        method: scenario.body ? "POST" : "GET",
        headers: {
          traceparent: `00-${traceId}-1234567890abcdef-01`,
          ...(scenario.authenticated
            ? { authorization: `Bearer ${login.token}` }
            : {}),
          ...(scenario.body ? { "content-type": "application/json" } : {}),
        },
        ...(scenario.body ? { body: JSON.stringify(scenario.body) } : {}),
      }),
    );
    expect(response.status).toBe(scenario.status);
    expect(response.headers.get("x-request-id")).toBe(traceId);
  }
  const probe = await createApiFetchHandler(testEnv)(
    new Request("http://localhost:3310/api/health", {
      headers: { traceparent: `00-${traceId}-1234567890abcdef-01` },
    }),
  );
  expect(probe.status).toBe(200);
  expect(probe.headers.get("x-request-id")).toBeNull();
  await eventually(
    async () =>
      Schema.decodeUnknownSync(TraceResponse)(
        await (await fetch(`${urls.jaeger}/api/traces/${traceId}`)).json(),
      ),
    (value) => {
      const names = value.data.flatMap((trace) =>
        trace.spans.map((span) => span.operationName),
      );
      const count = (name: string) => names.filter((other) => other === name).length;
      expect(count("http.request")).toBe(cases.length);
      expect(count("application.getModules")).toBe(1);
      expect(count("application.health")).toBe(0);
      const trace = JSON.stringify(value);
      expect(trace).toContain("connect ECONNREFUSED");
      expect(trace).not.toContain("private-http-input-sentinel");
    },
  );
  await eventually(
    async () =>
      Schema.decodeUnknownSync(LokiResponse)(
        await (
          await fetch(
            `${urls.loki}/loki/api/v1/query_range?query=${encodeURIComponent('{service_name="tx-observability-adversarial"} | trace_id="' + traceId + '"')}&limit=100`,
          )
        ).json(),
      ),
    (value) => {
      const log = JSON.stringify(value);
      expect(log).toContain("HTTP request rejected");
      expect(log).toContain("HTTP request failed");
      expect(log).toContain("connect ECONNREFUSED");
      expect(log).not.toContain("private-http-input-sentinel");
    },
  );
  await eventually(
    async () =>
      Schema.decodeUnknownSync(PromResponse)(
        await (
          await fetch(
            `${urls.prometheus}/api/v1/query?query=${encodeURIComponent('sum(http_server_requests_total{service_name="tx-observability-adversarial"})')}`,
          )
        ).json(),
      ),
    (value) => expect(Number(value.data.result[0]?.value[1])).toBe(cases.length),
  );
});

async function eventually<A>(
  read: () => Promise<A>,
  check: (value: A) => void,
) {
  // A running process sends its metrics every 30 seconds.
  const end = Date.now() + 45_000;
  for (;;) {
    try {
      const value = await read();
      check(value);
      return value;
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

it("ingests real API, database, outbox, native metering and settlement spans, logs and exact invocation counts", async () => {
  const urls = decodeUrls(process.env.OTEL_TEST_URLS);
  const testEnv = {
    ...env,
    TEMPORAL_ENABLED: "true",
    OTEL_EXPORTER_OTLP_ENDPOINT: urls.collector,
    OTEL_SERVICE_NAME: "tx-observability-test",
  };
  const { app, actor, organization } = await run(
    createTenantScenario(testEnv, {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Telemetry",
      credits: 100,
    }),
  );
  const tenant = organization.id;
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const carrier: TraceCarrier = {
    traceparent: `00-${traceId}-1234567890abcdef-01`,
    tracestate: "test=collector",
  };
  const jobId = crypto.randomUUID();
  const requested = await createApiFetchHandler(testEnv)(
    new Request(
      `http://localhost:3310/api/organizations/${tenant}/native-jobs`,
      {
        method: "POST",
        headers: {
          ...Object.fromEntries(actor.headers),
          ...carrier,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: jobId,
          target: "rendering",
          kind: "metered-smoke",
          input: {},
          billing: {
            mode: "metered",
            budgetCredits: 20,
            pricingPolicyId: "standard-v1",
          },
          deadlineAt: Date.now() + 60000,
        }),
      },
    ),
  );
  expect(requested.status).toBe(200);
  const trace = await run(
    observe(
      Effect.gen(function* () {
        yield* prepareNativeJob(testEnv, tenant, jobId);
        return yield* currentTrace;
      }),
      "workflow.native.reserve",
      testEnv,
      carrier,
    ),
  );
  const { placement } = await run(resolveTenant(testEnv, tenant));
  const message = {
    tenantId: tenant,
    eventId: `native:requested:${tenant}:${jobId}`,
    databaseId: placement.databaseId,
  };
  const dispatch = await run(loadNativeDispatch(testEnv, message));
  expect(dispatch.event.traceContext?.traceparent.split("-")[1]).toBe(traceId);
  expect(dispatch.event.traceContext?.tracestate).toBe("test=collector");
  await run(
    observe(
      Effect.gen(function* () {
        yield* executeNativeMeter(testEnv, message, {
          action: "allocate",
          actionId: "call",
          operation: "fake-render",
          maxCredits: 10,
        });
        const claim = yield* executeNativeMeter(testEnv, message, {
          action: "claim",
          actionId: "call",
        });
        if (claim.type !== "action" || !claim.value) return;
        yield* executeNativeMeter(testEnv, message, {
          action: "record",
          actionId: "call",
          claimToken: claim.value.claimToken,
          providerReference: "fake-proof",
          providerCostUsd: "0.005",
          result: { ok: true },
        });
        yield* nativeJob(testEnv, tenant, (jobs) =>
          jobs.complete(jobId, "failed", {
            error: "Fake failure after paid work",
          }),
        );
      }),
      "native.activity",
      testEnv,
      dispatch.event.traceContext,
    ),
  );
  await run(
    observe(
      settleNativeJob(testEnv, tenant, jobId),
      "workflow.native.settle",
      testEnv,
      trace,
    ),
  );
  const account = await run(
    continueTrace(app.execute("getCreditAccount", { tenantId: tenant }, actor), carrier),
  );
  expect(account.balance).toBe(94);
  const unsampled = crypto.randomUUID().replaceAll("-", "");
  await Promise.all(
    [1, 2].map(() =>
      run(
        observe(Effect.succeed(true), "test.unsampled", testEnv, {
          traceparent: `00-${unsampled}-1234567890abcdef-00`,
        }),
      ),
    ),
  );
  await run(
    observe(
      Effect.logInfo("token=fake-secret-for-redaction-test"),
      "test.redaction",
      testEnv,
      carrier,
    ),
  );
  // As a process does when it stops: everything arrives without waiting for the timer.
  await closeTelemetry();
  const ingested = await eventually(
    async () =>
      Schema.decodeUnknownSync(TraceResponse)(
        await (await fetch(`${urls.jaeger}/api/traces/${traceId}`)).json(),
      ),
    (value) => {
      const names = value.data.flatMap((t) =>
        t.spans.map((s) => s.operationName),
      );
      for (const name of [
        "application.requestNativeJob",
        "application.getCreditAccount",
        "workflow.native.reserve",
        "native.activity",
        "workflow.native.settle",
        "infrastructure.call",
      ])
        expect(names).toContain(name);
    },
  );
  const spans = ingested.data[0].spans;
  const reserve = spans.find(
    (s) => s.operationName === "workflow.native.reserve",
  );
  const activity = spans.find((s) => s.operationName === "native.activity");
  assert(reserve && activity, "the trace carries the reserve and activity spans");
  expect(
    activity.references.some(
      (reference) => reference.spanID === reserve.spanID,
    ),
  ).toBe(true);
  const metricQuery = encodeURIComponent(
    'sum(application_invocations_total{service_name="tx-observability-test",operation!="http.request"})',
  );
  await eventually(
    async () =>
      Schema.decodeUnknownSync(PromResponse)(
        await (
          await fetch(`${urls.prometheus}/api/v1/query?query=${metricQuery}`)
        ).json(),
      ),
    (value) => expect(Number(value.data.result[0]?.value[1])).toBe(10),
  );
  await eventually(
    async () =>
      Schema.decodeUnknownSync(LokiResponse)(
        await (
          await fetch(
            `${urls.loki}/loki/api/v1/query_range?query=${encodeURIComponent('{service_name="tx-observability-test"} | trace_id="' + traceId + '"')}&limit=100`,
          )
        ).json(),
      ),
    (value) =>
      expect(
        value.data.result.flatMap((stream) => stream.values).length,
      ).toBeGreaterThan(0),
  );
  const noTrace = Schema.decodeUnknownSync(
    Schema.Struct({ data: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json))) }),
  )(await (await fetch(`${urls.jaeger}/api/traces/${unsampled}`)).json());
  expect(noTrace.data ?? []).toHaveLength(0);
  await eventually(
    async () =>
      Schema.decodeUnknownSync(LokiResponse)(
        await (
          await fetch(
            `${urls.loki}/loki/api/v1/query_range?query=${encodeURIComponent('{service_name="tx-observability-test"} |= "REDACTED"')}&limit=100`,
          )
        ).json(),
      ),
    (value) => {
      const logs = value.data.result
        .flatMap((stream) => stream.values.map((value) => value[1]))
        .join(" ");
      expect(logs).toContain("REDACTED");
      expect(logs).not.toContain("fake-secret-for-redaction-test");
    },
  );
});
