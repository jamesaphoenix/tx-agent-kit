import { printLog } from "@tx-agent-kit/runtime";
import { expect, it, vi } from "vitest";
import { temporalLogger } from "./logger";

it("logs what Temporal's SDK says and why, and which job it is about, but not its input", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const logger = temporalLogger(printLog);
  logger.debug("Activity started", { workflowId: "workflow-1" });
  logger.warn("Activity failed", {
    workflowId: "workflow-1",
    attempt: 2,
    durationMs: 12,
    error: new Error("The voice does not exist"),
    input: { text: "private-input" },
  });
  logger.warn("Activity failed without a reason");

  const [failed, bare] = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
  expect(warn).toHaveBeenCalledTimes(2);
  expect(failed).toMatchObject({
    severity: "WARN",
    message: "Activity failed",
    attributes: { workflowId: "workflow-1", attempt: 2, durationMs: 12 },
    error: expect.stringContaining("The voice does not exist"),
  });
  expect(JSON.stringify(failed)).not.toContain("private-input");
  expect(bare).not.toHaveProperty("error");
  warn.mockRestore();
});
