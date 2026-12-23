import { expect, it, vi } from "vitest";
import { onceAMinute, reportTelemetryExport } from "./telemetry-diagnostics";

it("lets each thing through once a minute", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  const isDue = onceAMinute();
  expect([isDue("a"), isDue("a"), isDue("b")]).toEqual([true, false, true]);
  vi.setSystemTime(59_999);
  expect(isDue("a")).toBe(false);
  vi.setSystemTime(60_000);
  expect([isDue("a"), isDue("a")]).toEqual([true, false]);
  vi.useRealTimers();
});

it("prints why telemetry got lost, once a minute for each signal", () => {
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  for (let count = 0; count < 100; count++) reportTelemetryExport("traces", "HTTP 401");
  reportTelemetryExport("metrics", "HTTP 429");
  expect(print.mock.calls.map(([line]) => JSON.parse(String(line)))).toMatchObject([
    { message: "Telemetry could not be sent", attributes: { signal: "traces", reason: "HTTP 401" } },
    { message: "Telemetry could not be sent", attributes: { signal: "metrics", reason: "HTTP 429" } },
  ]);
});
