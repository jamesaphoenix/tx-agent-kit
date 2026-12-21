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
import { Effect } from "effect";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { activities } from "./activities";
import type { NativeConfig } from "./config";
import { closeNativeDatabasePools, loadDispatch } from "./data";
import { dispatchNative } from "./dispatch";

const postgresConfigured = Boolean(
  process.env.DATABASE_URL ||
    (process.env.TEST_CONTROL_DB_URL &&
      process.env.TEST_SHARD_0_URL &&
      process.env.TEST_SHARD_1_URL),
);

it.skipIf(!postgresConfigured)(
  "executes the real native activities against shared Postgres services",
  async () => {
    const fallback = process.env.DATABASE_URL ?? "";
    const urls = {
      CONTROL_DB: process.env.TEST_CONTROL_DB_URL ?? fallback,
      SHARD_0: process.env.TEST_SHARD_0_URL ?? fallback,
      SHARD_1: process.env.TEST_SHARD_1_URL ?? fallback,
    };
    let temporal: TestWorkflowEnvironment | undefined;
    try {
      const tenantId = `native-activity-${crypto.randomUUID()}`;
      const jobId = `native-job-${crypto.randomUUID()}`;
      await run(placeTenant(env, tenantId, "shard-0"));
      await run(
        inTenantDatabase(
          env,
          env.SHARD_0,
          tenantId,
          Credits.use((s) =>
            Effect.gen(function* () {
              yield* s.grant("fixture", 10);
              yield* s.reserveInternal(jobId, 2, "native:rendering:smoke", 120000);
            }),
          ),
          Credits.Live,
        ),
      );
      await run(
        nativeJob(env, tenantId, (s) =>
          s.request({
            id: jobId,
            target: "rendering",
            kind: "smoke",
            input: {},
            credits: 2,
            deadlineAt: Date.now() + 60000,
          }),
        ),
      );
      await run(nativeJob(env, tenantId, (s) => s.ready(jobId)));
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
      const message = {
        tenantId,
        databaseId: "shard-0",
        eventId: nativeEventId("requested", tenantId, jobId),
      };
      const worker = await Worker.create({
        connection: temporal.nativeConnection,
        taskQueue: "native-activity-rendering",
        workflowsPath: fileURLToPath(
          new URL("./workflows.ts", import.meta.url),
        ),
        activities: activities(config, "rendering"),
      });
      await worker.runUntil(async () => {
        await dispatchNative(
          client,
          config,
          message,
          await loadDispatch(config, message),
        );
        const result = await client.workflow
          .getHandle(`native-activity:native:${tenantId}:${jobId}`)
          .result();
        expect(result).toEqual({ ok: true, target: "rendering" });
      });
      const job = await run(nativeJob(env, tenantId, (s) => s.get(jobId)));
      expect(job.status).toBe("succeeded");
      expect(job.result).toEqual({ ok: true, target: "rendering" });
    } finally {
      await temporal?.teardown();
      await closeNativeDatabasePools();
    }
  },
);
