import { databaseVariables, startProcess } from "@tx-agent-kit/runtime/testing";
import { expect, it, vi } from "vitest";

const startWorker = (variables: Readonly<Record<string, string>>) =>
  startProcess(new URL("./index.ts", import.meta.url), variables);

it("runs until it is told to stop, which is not an error", async () => {
  await Promise.all(
    (["SIGTERM", "SIGINT"] as const).map(async (signal) => {
      const worker = startWorker(databaseVariables);
      await vi.waitFor(
        () => expect(worker.output()).toContain("The worker process has started"),
        { timeout: 20_000 },
      );
      expect(await worker.stop(signal)).toBe(0);
      // It may warn about events that other tests have left in the database.
      expect(worker.output()).not.toContain("ERROR");
    }),
  );
});

it("ends with an error that names a missing setting", async () => {
  const { POSTGRES_SHARD_1_URL: _missing, ...incomplete } = databaseVariables;
  const [withoutDatabase, withoutTemporal] = [
    startWorker(incomplete),
    startWorker({
      ...databaseVariables,
      ENVIRONMENT: "staging",
      APP_URL: "https://staging.example.test",
      AUTH_SECRET: "a-secret-of-at-least-32-characters",
      DEFAULT_SHARD: "shard-0",
      TEMPORAL_ENABLED: "true",
    }),
  ];
  expect(await withoutDatabase.exitCode).toBe(1);
  expect(withoutDatabase.output()).toContain("POSTGRES_SHARD_1_URL");
  expect(await withoutTemporal.exitCode).toBe(1);
  expect(withoutTemporal.output()).toContain("TEMPORAL_ADDRESS");
});
