import { describe, expect, it, vi } from "vitest";
import {
  closeTelemetry,
  connect,
  forTenant,
  openNodeAppEnv,
  readDatabaseUrls,
} from "../../index";
import { integer, tenantTable, text } from "../../schema";
import { databaseVariables, env } from "../../testing";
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

describe("a shard as one organization sees it", () => {
  const auditLog = tenantTable("audit_log", {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    resourceId: text("resource_id").notNull(),
    createdAt: integer("created_at").notNull(),
  });
  const row = (tenantId: string) => ({
    id: crypto.randomUUID(),
    tenantId,
    actorId: "actor",
    action: "made",
    resourceId: "resource",
    createdAt: 0,
  });

  /** A new organization with one row, and the shard as it sees it. */
  const organization = async () => {
    const tenantId = crypto.randomUUID();
    const tenant = forTenant(env.SHARD_0, tenantId);
    await connect(tenant).insert(auditLog).values(row(tenantId));
    return { tenantId, tenant };
  };
  /** What the shard holds for an organization, whoever asks. */
  const actions = async (tenantId: string) =>
    (
      await env.SHARD_0.prepare("SELECT action FROM audit_log WHERE tenant_id = ?")
        .bind(tenantId)
        .all<{ action: string }>()
    ).results.map(({ action }) => action);

  it("touches only its own rows, also when a query forgets its filter", async () => {
    const [first, second] = [await organization(), await organization()];
    const { tenant } = first;
    const own = [{ tenantId: first.tenantId }];
    const all = 'SELECT tenant_id AS "tenantId" FROM audit_log';

    expect(await tenant.prepare(all).all()).toEqual({ results: own });
    expect((await tenant.batch([tenant.prepare(all)]))[0].results).toEqual(own);
    expect(
      await connect(tenant).select({ tenantId: auditLog.tenantId }).from(auditLog),
    ).toEqual(own);
    expect(
      await tenant.prepare(`${all} WHERE tenant_id = ?`).bind(second.tenantId).all(),
    ).toEqual({ results: [] });

    const one = { meta: { changes: 1 } };
    expect(await tenant.prepare("UPDATE audit_log SET action = 'changed'").run()).toEqual(one);
    expect(await actions(first.tenantId)).toEqual(["changed"]);
    expect(await tenant.prepare("DELETE FROM audit_log").run()).toEqual(one);
    expect(await actions(first.tenantId)).toEqual([]);
    expect(await actions(second.tenantId)).toEqual(["made"]);
  });

  it("refuses to write a row of another organization, and then saves nothing", async () => {
    const [first, second] = [await organization(), await organization()];
    const { tenant } = first;
    const refused = { code: "42501" };
    const move = "UPDATE audit_log SET tenant_id = ?";

    await expect(tenant.prepare(move).bind(second.tenantId).run()).rejects.toMatchObject(refused);
    await expect(
      tenant.batch([
        tenant.prepare("UPDATE audit_log SET action = 'changed'"),
        tenant.prepare(move).bind(second.tenantId),
      ]),
    ).rejects.toMatchObject(refused);
    const client = connect(tenant);
    const insert = client.insert(auditLog).values(row(second.tenantId));
    await expect(insert).rejects.toMatchObject({ cause: refused });
    await expect(
      client.batch([client.update(auditLog).set({ action: "changed" }), insert]),
    ).rejects.toMatchObject(refused);
    await expect(client.transaction(async () => {})).rejects.toThrow("Use the transaction");

    expect(await actions(first.tenantId)).toEqual(["made"]);
    expect(await actions(second.tenantId)).toEqual(["made"]);
  });

  it("never mixes organizations that share connections, and gives those back as they were", async () => {
    const organizations = await Promise.all(Array.from({ length: 8 }, organization));
    const seen = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const { tenantId, tenant } = organizations[i % organizations.length];
        const query = tenant.prepare("SELECT tenant_id FROM audit_log");
        let divisionRejected = true;
        if (i % 5 === 0) {
          divisionRejected = await tenant
            .prepare("SELECT 1 / 0")
            .all()
            .then(
              () => false,
              (error: Error) => error.message.includes("division by zero"),
            );
        }
        const [{ results }] = i % 2 === 0 ? [await query.all()] : await tenant.batch([query]);
        return divisionRejected && results.length === 1 && results[0].tenant_id === tenantId;
      }),
    );
    expect(new Set(seen)).toEqual(new Set([true]));

    const logins = await Promise.all(
      Array.from({ length: 20 }, () =>
        env.SHARD_0.prepare(
          "SELECT current_user = session_user AS itself, count(DISTINCT tenant_id) >= 8 AS all FROM audit_log",
        ).first(),
      ),
    );
    expect(new Set(logins.map((login) => JSON.stringify(login)))).toEqual(
      new Set([JSON.stringify({ itself: true, all: true })]),
    );
  });
});
