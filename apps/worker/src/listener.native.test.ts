import type { NativeMessage } from "@tx-agent-kit/runtime";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startListener } from "./listener";

const shardUrl =
  process.env.TEST_SHARD_0_URL ?? process.env.TEST_CONTROL_DB_URL ?? "";

describe.skipIf(!shardUrl)("Postgres LISTEN/NOTIFY native outbox listener", () => {
  let pool: Pool;
  const owned: Awaited<ReturnType<typeof startListener>>[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: shardUrl });
  });

  afterAll(async () => {
    await Promise.all(owned.map((listener) => listener.close()));
    await pool?.end();
  });

  const eventually = async (check: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for notification");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  async function insert(connection: Pick<Client, "query">, id: string) {
    await connection.query(
      "INSERT INTO domain_events(id,tenant_id,type,payload,created_at) VALUES ($1,'native-tenant','native.requested',$2,$3)",
      [id, JSON.stringify({ jobId: id }), Date.now()],
    );
  }

  it("uses commit notifications without waiting for the recovery sweep; rollback emits no dispatch", async () => {
    const seen: string[] = [];
    owned.push(
      await startListener({
        connectionString: shardUrl,
        databaseId: "shard-0",
        recoverySeconds: 3600,
        deliver: async (message) => {
          seen.push(message.eventId);
        },
      }),
    );
    const rolledBackId = `rolled-back-${crypto.randomUUID()}`;
    const committedId = `committed-${crypto.randomUUID()}`;
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await insert(connection, rolledBackId);
      await connection.query("ROLLBACK");
      await connection.query("BEGIN");
      await insert(connection, committedId);
      expect(seen).not.toContain(committedId);
      await connection.query("COMMIT");
      await eventually(() => seen.includes(committedId));
      expect(seen).not.toContain(rolledBackId);
    } finally {
      connection.release();
    }
  });

  it("recovers lost session wakeups at startup and leases concurrently without duplicate acceptance", async () => {
    await Promise.all(owned.splice(0).map((listener) => listener.close()));
    const missedId = `missed-notification-${crypto.randomUUID()}`;
    await insert(pool, missedId);
    const seen: string[] = [];
    const options = {
      connectionString: shardUrl,
      databaseId: "shard-0",
      recoverySeconds: 3600,
      deliver: async (message: NativeMessage) => {
        seen.push(message.eventId);
      },
    };
    owned.push(
      ...(await Promise.all([startListener(options), startListener(options)])),
    );
    await eventually(() => seen.includes(missedId));
    expect(seen.filter((id) => id === missedId)).toHaveLength(1);
    const receipt = await pool.query(
      "SELECT status FROM event_deliveries WHERE event_id=$1",
      [missedId],
    );
    expect(receipt.rows[0].status).toBe("accepted");
  });

  const DAY = 24 * 60 * 60 * 1000;
  async function insertAt(id: string, createdAt: number, attempts: number) {
    await pool.query(
      "INSERT INTO domain_events(id,tenant_id,type,payload,created_at) VALUES ($1,'native-tenant','native.requested',$2,$3)",
      [id, JSON.stringify({ jobId: id }), createdAt],
    );
    await pool.query(
      "INSERT INTO event_deliveries(id,tenant_id,event_id,consumer,status,attempts,next_attempt_at) VALUES($1,'native-tenant',$2,'temporal','pending',$3,0)",
      [`temporal:${id}`, id, attempts],
    );
  }

  const receipt = async (id: string) =>
    (
      await pool.query<{
        status: string;
        attempts: number;
        next_attempt_at: number;
      }>(
        "SELECT status,attempts::int AS attempts,next_attempt_at::float8 AS next_attempt_at FROM event_deliveries WHERE event_id=$1",
        [id],
      )
    ).rows[0];

  it("keeps retrying a delivery that has failed many times inside the five-day window, with capped jittered backoff", async () => {
    await Promise.all(owned.splice(0).map((listener) => listener.close()));
    const id = `four-day-outage-${crypto.randomUUID()}`;
    await insertAt(id, Date.now() - 4 * DAY, 200);
    const before = Date.now();
    let calls = 0;
    let dead = 0;
    owned.push(
      await startListener({
        connectionString: shardUrl,
        databaseId: "shard-0",
        recoverySeconds: 3600,
        deliver: async () => {
          calls++;
          throw new Error("temporal unavailable");
        },
        onDead: async () => {
          dead++;
        },
      }),
    );
    const after = Date.now();
    const row = await receipt(id);
    expect(calls).toBe(1);
    expect(dead).toBe(0);
    expect(row).toMatchObject({ status: "pending", attempts: 201 });
    expect(row.next_attempt_at).toBeGreaterThanOrEqual(before + 24 * 60 * 1000);
    expect(row.next_attempt_at).toBeLessThanOrEqual(after + 30 * 60 * 1000);
  });

  it("dead-letters a delivery still failing five days after its event, retaining it for explicit replay", async () => {
    await Promise.all(owned.splice(0).map((listener) => listener.close()));
    const sixDayId = `six-day-outage-${crypto.randomUUID()}`;
    const fiveDayId = `just-over-five-days-${crypto.randomUUID()}`;
    await insertAt(sixDayId, Date.now() - 6 * DAY, 300);
    await insertAt(fiveDayId, Date.now() - 5 * DAY - 1000, 0);
    let dead = 0;
    const listener = await startListener({
      connectionString: shardUrl,
      databaseId: "shard-0",
      recoverySeconds: 3600,
      deliver: async () => {
        throw new Error("temporal unavailable");
      },
      onDead: async () => {
        dead++;
      },
    });
    owned.push(listener);
    await listener.drain();
    expect(dead).toBe(2);
    expect(await receipt(sixDayId)).toMatchObject({
      status: "dead",
      attempts: 301,
    });
    expect(await receipt(fiveDayId)).toMatchObject({
      status: "dead",
      attempts: 1,
    });
  });
});
