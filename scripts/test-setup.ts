import { afterAll, beforeAll } from "vitest";
import { databaseTestRuntime } from "@tx-agent-kit/runtime/testing";
import { resetFactorySequence } from "@tx-agent-kit/testing";

// Test files share one database and each runs in its own worker, so every file numbers its rows from
// a different start. Otherwise two files that insert factory rows create the same ids and slugs.
resetFactorySequence(Number(process.env.VITEST_WORKER_ID) * 10_000);

beforeAll(() => {
  databaseTestRuntime.ensureOpen();
});

afterAll(async () => {
  await databaseTestRuntime.dispose();
});
