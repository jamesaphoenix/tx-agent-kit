import { afterAll, beforeAll } from "vitest";
import { databaseTestRuntime } from "@tx-agent-kit/runtime/testing";

beforeAll(() => {
  databaseTestRuntime.ensureOpen();
});

afterAll(async () => {
  await databaseTestRuntime.dispose();
});
