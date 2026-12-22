import { observabilityStack } from "./observability-stack";
import { command } from "./process";

/** Runs the `*.observability.test.ts` files against their own Collector, Jaeger, Prometheus and Loki. */
const stack = await observabilityStack();
const stop = (code: number) => {
  void stack.close().finally(() => process.exit(code));
};
process.once("SIGINT", () => stop(130));
process.once("SIGTERM", () => stop(143));
try {
  process.env.OTEL_TEST_URLS = JSON.stringify(stack.urls);
  await command("pnpm", [
    "exec",
    "vitest",
    "run",
    "--project",
    "observability",
  ]);
} finally {
  await stack.close();
}
