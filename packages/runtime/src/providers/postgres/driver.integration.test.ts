import { expect, it, vi } from "vitest";
import { closeTelemetry, openNodeAppEnv, readDatabaseUrls } from "../../index";
import { databaseVariables } from "../../testing";
import type { DatabaseEnv } from "./driver";

/** Opens the databases like a process does, and returns what it told the collector until its end. */
const told = async (use: (env: DatabaseEnv) => Promise<void>) => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, { body }: RequestInit) => {
    sent.push(await new Response(body).text());
    return Response.json({});
  });
  const { env, dispose } = openNodeAppEnv({
    urls: readDatabaseUrls(databaseVariables),
    overrides: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" },
  });
  await use(env);
  await dispose();
  await closeTelemetry();
  return sent.join("\n");
};

it("says why it lost a connection that waited for work, and goes on with another one", async () => {
  const log = await told(async ({ CONTROL_DB, SHARD_0 }) => {
    const { rows } = await SHARD_0.pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const lost = new Promise((resolve) => SHARD_0.pool.once("error", resolve));
    await CONTROL_DB.pool.query("SELECT pg_terminate_backend($1)", [rows[0].pid]);
    await lost;
    expect((await SHARD_0.pool.query("SELECT 1")).rowCount).toBe(1);
  });
  expect(log).toContain("A database connection was lost");
  expect(log).toContain("terminating connection due to administrator command");
});

it("fails a transaction for the reason that ended its connection, and says once that it is gone", async () => {
  const log = await told(async ({ SHARD_0 }) => {
    await expect(
      SHARD_0.transaction((connection) =>
        connection.query("SELECT pg_terminate_backend(pg_backend_pid())"),
      ),
    ).rejects.toThrow("terminating connection due to administrator command");
    expect((await SHARD_0.pool.query("SELECT 1")).rowCount).toBe(1);
  });
  expect(log.match(/A database connection was lost/g)).toHaveLength(1);
});
