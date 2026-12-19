import { expect, it, vi } from "vitest";
import { exportDiagnostics } from "./telemetry-diagnostics";
it("bounds outage diagnostics per signal and never accepts exception text or credentials", () => {
  const warn = vi.fn();
  let now = 0;
  const report = exportDiagnostics(warn, () => now);
  for (let index = 0; index < 100; index++) report("traces", "unauthorized");
  report("metrics", "rate_limited");
  expect(warn.mock.calls).toEqual([
    ["Telemetry export failed", { signal: "traces", reason: "unauthorized" }],
    ["Telemetry export failed", { signal: "metrics", reason: "rate_limited" }],
  ]);
  now = 60000;
  report("traces", "network");
  expect(warn).toHaveBeenCalledTimes(3);
});
