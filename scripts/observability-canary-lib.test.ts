import { expect, it } from "vitest";
import {
  correlatedLogs,
  freshMetrics,
  canaryTrace,
} from "./observability-canary-lib";
it("requires both transport and application spans and an actually correlated log span", () => {
  const trace = {
    spans: [
      { name: "http.request", spanId: "255" },
      { name: "application.getModules", spanId: "256" },
    ],
  };
  expect(canaryTrace(trace)).toBe(true);
  expect(canaryTrace({ spans: [trace.spans[0]] })).toBe(false);
  expect(
    correlatedLogs(
      {
        entries: [
          { trace: "projects/test/traces/id", spanId: "0000000000000100" },
        ],
      },
      trace,
      "projects/test/traces/id",
    ),
  ).toBe(true);
  expect(
    correlatedLogs(
      {
        entries: [
          { trace: "projects/test/traces/id", spanId: "0000000000000001" },
        ],
      },
      trace,
      "projects/test/traces/id",
    ),
  ).toBe(false);
  expect(
    correlatedLogs(
      { entries: [{ trace: "another-trace", spanId: "0000000000000100" }] },
      trace,
      "projects/test/traces/id",
    ),
  ).toBe(false);
});
it("rejects stale metrics even when the query itself was evaluated just now", () => {
  expect(
    freshMetrics({ data: { result: [{ value: [1000, "100"] }] } }, 1000),
  ).toBe(false);
  expect(
    freshMetrics({ data: { result: [{ value: [1000, "1000"] }] } }, 1000),
  ).toBe(true);
  expect(
    freshMetrics({ data: { result: [{ value: [1000, "NaN"] }] } }, 1000),
  ).toBe(false);
  expect(freshMetrics({}, 1000)).toBe(false);
});
