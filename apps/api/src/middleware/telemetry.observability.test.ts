import {
  createApplication,
  Credits,
  executeNativeMeter,
  inTenant,
  loadNativeDispatch,
  NativeJobs,
  prepareNativeJob,
  resolveTenant,
  settleNativeJob,
} from "@tx-agent-kit/application";
import {
  currentTrace,
  observe,
  run,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Schema } from "effect";
import { assert, expect, it } from "vitest";
import { createApiFetchHandler } from "../router";

const Span = Schema.Struct({
  spanID: Schema.String,
  operationName: Schema.String,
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
    { path: "/api/modules", status: 503, unavailable: true },
  ];
  for (const scenario of cases) {
    const handler = createApiFetchHandler(
      scenario.unavailable ? { ...testEnv, AUTH_SECRET: "" } : testEnv,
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
      const spans = value.data.flatMap((trace) => trace.spans);
      expect(
        spans.filter((span) => span.operationName === "http.request"),
      ).toHaveLength(4);
      expect(
        spans.filter((span) => span.operationName === "application.health"),
      ).toHaveLength(0);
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
      const lines = value.data.result
        .flatMap((stream) => stream.values.map((line) => line[1]))
        .join("\n");
      expect(lines).toContain("HTTP request rejected");
      expect(lines).toContain("HTTP request failed");
      expect(lines).not.toContain("private-http-input-sentinel");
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
    (value) => expect(Number(value.data.result[0]?.value[1])).toBe(4),
  );
});

async function eventually<A>(
  read: () => Promise<A>,
  check: (value: A) => void,
) {
  const end = Date.now() + 20000;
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

it("ingests real API, database, outbox, native metering and settlement spans, logs and exact invocation deltas", async () => {
  const urls = decodeUrls(process.env.OTEL_TEST_URLS);
  const testEnv = {
    ...env,
    TEMPORAL_ENABLED: "true",
    OTEL_EXPORTER_OTLP_ENDPOINT: urls.collector,
    OTEL_SERVICE_NAME: "tx-observability-test",
  };
  const app = createApplication(testEnv);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Telemetry",
      password: "observability-test-123",
    },
  });
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const carrier: TraceCarrier = {
    traceparent: `00-${traceId}-1234567890abcdef-01`,
    tracestate: "test=collector",
  };
  const actor = {
    userId: login.user.id,
    headers: new Headers({
      authorization: `Bearer ${login.token}`,
      ...carrier,
    }),
  };
  const tenant = (
    await run(
      app.execute(
        "createOrganization",
        { name: "Telemetry", slug: crypto.randomUUID() },
        actor,
      ),
    )
  ).id;
  await run(
    inTenant(
      testEnv,
      tenant,
      Credits.use((s) => s.grant("telemetry-fixture", 100)),
      Credits.Live,
    ),
  );
  const jobId = crypto.randomUUID();
  const requested = await createApiFetchHandler(testEnv)(
    new Request(
      `http://localhost:3310/api/organizations/${tenant}/native-jobs`,
      {
        method: "POST",
        headers: {
          ...Object.fromEntries(actor.headers),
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
        yield* inTenant(
          testEnv,
          tenant,
          NativeJobs.use((s) =>
            s.complete(jobId, "failed", {
              error: "Fake failure after paid work",
            }),
          ),
          NativeJobs.Live,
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
  expect(
    (
      await run(
        inTenant(
          testEnv,
          tenant,
          Credits.use((s) => s.account()),
          Credits.Live,
        ),
      )
    ).balance,
  ).toBe(94);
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
        "application.createOrganization",
        "application.requestNativeJob",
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
    (value) => expect(Number(value.data.result[0]?.value[1])).toBe(5),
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
  await eventually(
    async () =>
      Schema.decodeUnknownSync(PromResponse)(
        await (
          await fetch(`${urls.prometheus}/api/v1/query?query=${metricQuery}`)
        ).json(),
      ),
    (value) => expect(Number(value.data.result[0]?.value[1])).toBe(8),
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
