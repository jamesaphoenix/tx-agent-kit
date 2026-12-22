import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import {
  Credits,
  inTenantDatabase,
  nativeJob,
  placeTenant,
} from "@tx-agent-kit/application";
import { nativeEventId, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { Effect } from "effect";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { activities } from "./activities";
import type { NativeConfig } from "./config";
import { closeNativeDatabasePools, loadDispatch } from "./data";
import { dispatchNative } from "./dispatch";
import { registrations } from "./registry";

const postgresConfigured = Boolean(
  process.env.DATABASE_URL ||
    (process.env.TEST_CONTROL_DB_URL &&
      process.env.TEST_SHARD_0_URL &&
      process.env.TEST_SHARD_1_URL),
);

it.skipIf(!postgresConfigured)(
  "runs the real native activities on Postgres, and reports a failed job once after its last retry",
  async () => {
    const fallback = process.env.DATABASE_URL ?? "";
    const urls = {
      CONTROL_DB: process.env.TEST_CONTROL_DB_URL ?? fallback,
      SHARD_0: process.env.TEST_SHARD_0_URL ?? fallback,
      SHARD_1: process.env.TEST_SHARD_1_URL ?? fallback,
    };
    vi.stubEnv("SENTRY_DSN", TEST_SENTRY_DSN);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response());
    let attempts = 0;
    registrations.rendering.broken = async () => {
      attempts++;
      throw new Error("Could not render the video of person@example.test");
    };
    let temporal: TestWorkflowEnvironment | undefined;
    try {
      const tenantId = `native-activity-${crypto.randomUUID()}`;
      await run(placeTenant(env, tenantId, "shard-0"));
      const readyJob = async (id: string, kind: string) => {
        await run(
          inTenantDatabase(
            env,
            env.SHARD_0,
            tenantId,
            Credits.use((s) =>
              Effect.gen(function* () {
                yield* s.grant(id, 10);
                yield* s.reserveInternal(id, 2, `native:rendering:${kind}`, 120000);
              }),
            ),
            Credits.Live,
          ),
        );
        await run(
          nativeJob(env, tenantId, (s) =>
            s.request({
              id,
              target: "rendering",
              kind,
              input: {},
              credits: 2,
              deadlineAt: Date.now() + 60000,
            }),
          ),
        );
        await run(nativeJob(env, tenantId, (s) => s.ready(id)));
      };
      await readyJob("smoke-job", "smoke");
      await readyJob("broken-job", "broken");
      temporal = await TestWorkflowEnvironment.createTimeSkipping();
      const { client } = temporal;
      const config: NativeConfig = {
        environment: "local",
        project: "tx-agent-kit",
        prefix: "native-activity",
        database: "postgres",
        address: "unused:7233",
        namespace: temporal.client.options.namespace,
        tls: false,
        auth: "none",
        dispatcherUrl: "http://127.0.0.1:1",
        apiUrl: "http://127.0.0.1:1",
        queuePrefix: "native-activity",
        recoverySeconds: 60,
        postgresUrls: urls,
        connection: {
          address: "unused:7233",
        },
      };
      const worker = await Worker.create({
        connection: temporal.nativeConnection,
        taskQueue: "native-activity-rendering",
        workflowsPath: fileURLToPath(
          new URL("./workflows.ts", import.meta.url),
        ),
        activities: activities(config, "rendering"),
      });
      const execute = async (id: string) => {
        const message = {
          tenantId,
          databaseId: "shard-0",
          eventId: nativeEventId("requested", tenantId, id),
        };
        await dispatchNative(
          client,
          config,
          message,
          await loadDispatch(config, message),
        );
        return client.workflow
          .getHandle(`native-activity:native:${tenantId}:${id}`)
          .result();
      };
      const storedJob = (id: string) =>
        run(nativeJob(env, tenantId, (s) => s.get(id)));
      await worker.runUntil(async () => {
        expect(await execute("smoke-job")).toEqual({
          ok: true,
          target: "rendering",
        });
        expect(sentryReports(fetch.mock.calls)).toEqual([]);
        await expect(execute("broken-job")).rejects.toThrow();
      });
      expect(await storedJob("smoke-job")).toMatchObject({
        status: "succeeded",
        result: { ok: true, target: "rendering" },
      });
      expect(await storedJob("broken-job")).toMatchObject({ status: "failed" });
      expect(attempts).toBe(3);
      expect(sentryReports(fetch.mock.calls)).toEqual([
        {
          type: "NativeJobFailed",
          value: "A native job failed after its last retry",
          environment: "local",
          tags: { target: "rendering", kind: "broken" },
        },
      ]);
      expect(JSON.stringify(fetch.mock.calls)).not.toContain("person@");
    } finally {
      delete registrations.rendering.broken;
      fetch.mockRestore();
      vi.unstubAllEnvs();
      await temporal?.teardown();
      await closeNativeDatabasePools();
    }
  },
);
