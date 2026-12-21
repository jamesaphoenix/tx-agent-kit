import { describe, expect, it } from "vitest";
import {
  postgresConnection,
  resolvePostgresConnections,
} from "./postgres-connections";

describe("postgres-connections", () => {
  it("resolves canonical POSTGRES_*_URL variables", () => {
    const env = {
      POSTGRES_CONTROL_DB_URL: "postgres://u:p@127.0.0.1:5432/control_db",
      POSTGRES_SHARD_0_URL: "postgres://u:p@127.0.0.1:5432/shard_0",
      POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
    };

    expect(resolvePostgresConnections(env)).toEqual({
      CONTROL_DB: "postgres://u:p@127.0.0.1:5432/control_db",
      SHARD_0: "postgres://u:p@127.0.0.1:5432/shard_0",
      SHARD_1: "postgres://u:p@127.0.0.1:5432/shard_1",
    });
  });

  it("accepts *_DATABASE_URL aliases matching apps/api and apps/worker", () => {
    const env = {
      CONTROL_DATABASE_URL: "postgresql://u:p@db.internal:5432/control_db",
      SHARD_0_DATABASE_URL: "postgresql://u:p@db.internal:5432/shard_0",
      SHARD_1_DATABASE_URL: "postgresql://u:p@db.internal:5432/shard_1",
    };

    expect(resolvePostgresConnections(env)).toEqual({
      CONTROL_DB: "postgresql://u:p@db.internal:5432/control_db",
      SHARD_0: "postgresql://u:p@db.internal:5432/shard_0",
      SHARD_1: "postgresql://u:p@db.internal:5432/shard_1",
    });
  });

  it("refuses silent fallback to a single DATABASE_URL", () => {
    const env = {
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/single_db",
    };

    expect(() => postgresConnection("CONTROL_DB", env)).toThrow(
      /POSTGRES_CONTROL_DB_URL \(or CONTROL_DATABASE_URL\)/,
    );
    expect(() => resolvePostgresConnections(env)).toThrow(
      /single DATABASE_URL fallback is not supported/,
    );
  });

  it("fails fast when CONTROL_DB collides with SHARD_0 or SHARD_1", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@127.0.0.1:5432/shared_db",
        POSTGRES_SHARD_0_URL: "postgres://u:p@127.0.0.1/shared_db",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/POSTGRES_CONTROL_DB_URL \/ CONTROL_DATABASE_URL.*POSTGRES_SHARD_0_URL \/ SHARD_0_DATABASE_URL/);

    expect(() =>
      resolvePostgresConnections({
        CONTROL_DATABASE_URL: "postgres://u:p@127.0.0.1:5432/control_db",
        SHARD_0_DATABASE_URL: "postgres://u:p@127.0.0.1:5432/shard_0",
        SHARD_1_DATABASE_URL: "postgres://u:p@127.0.0.1:5432/control_db",
      }),
    ).toThrow(/POSTGRES_CONTROL_DB_URL \/ CONTROL_DATABASE_URL.*POSTGRES_SHARD_1_URL \/ SHARD_1_DATABASE_URL/);
  });

  it("allows separate search_path schemas inside the same Postgres database", () => {
    const env = {
      POSTGRES_CONTROL_DB_URL:
        "postgres://postgres:pw@127.0.0.1:5432/postgres?options=-c%20search_path%3D%22test_control%22",
      POSTGRES_SHARD_0_URL:
        "postgres://postgres:pw@127.0.0.1:5432/postgres?options=-c%20search_path%3D%22test_shard0%22",
      POSTGRES_SHARD_1_URL:
        "postgres://postgres:pw@127.0.0.1:5432/postgres?options=-c%20search_path%3D%22test_shard1%22",
    };

    expect(resolvePostgresConnections(env)).toEqual({
      CONTROL_DB: env.POSTGRES_CONTROL_DB_URL,
      SHARD_0: env.POSTGRES_SHARD_0_URL,
      SHARD_1: env.POSTGRES_SHARD_1_URL,
    });
  });

  it("explicitly rejects ?schema= query parameters ignored by node-postgres", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?schema=control",
        POSTGRES_SHARD_0_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?schema=shard_0",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/ignores \?schema=.*options=-c search_path=/);
  });

  it("detects collision between implicit default public and explicit public search_path", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@127.0.0.1:5432/shared_db",
        POSTGRES_SHARD_0_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?options=-c%20search_path%3Dpublic",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);

    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@127.0.0.1:5432/shared_db",
        POSTGRES_SHARD_0_URL:
          'postgres://u:p@127.0.0.1:5432/shared_db?options=-c%20search_path%3D"$user",public',
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);
  });

  it("ignores non-schema options such as statement_timeout during collision detection", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@127.0.0.1:5432/shared_db",
        POSTGRES_SHARD_0_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?options=-c%20statement_timeout%3D5000",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);
  });

  it("normalizes -c search_path=, -csearch_path=, --search_path=, quotes, and whitespace identically", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL:
          'postgres://u:p@127.0.0.1:5432/shared_db?options=-c%20%20search_path%3D"control"',
        POSTGRES_SHARD_0_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?options=--search_path%3D'control'",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);

    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?options=-csearch_path%3Dcontrol,public",
        POSTGRES_SHARD_0_URL:
          "postgres://u:p@127.0.0.1:5432/shared_db?options=-c%20statement_timeout%3D5000%20-c%20search_path%3DCONTROL",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);
  });

  it("normalizes percent-encoded DB names and loopback hostnames (localhost, 127.0.0.1, [::1])", () => {
    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@localhost:5432/shared_db",
        POSTGRES_SHARD_0_URL: "postgres://u:p@127.0.0.1/shared%5Fdb",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);

    expect(() =>
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: "postgres://u:p@[::1]:5432/shared_db",
        POSTGRES_SHARD_0_URL: "postgres://u:p@LOCALHOST/shared_db",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      }),
    ).toThrow(/Postgres plane collision/);
  });

  it("throws a clean credential-redacted error on invalid URLs", () => {
    const secretPw = "super-secret-invalid-url-pw";
    let caught: Error | undefined;
    try {
      resolvePostgresConnections({
        POSTGRES_CONTROL_DB_URL: `postgres://app:${secretPw}@bad host:notaport/db`,
        POSTGRES_SHARD_0_URL: "postgres://u:p@127.0.0.1:5432/shard_0",
        POSTGRES_SHARD_1_URL: "postgres://u:p@127.0.0.1:5432/shard_1",
      });
    } catch (error) {
      if (error instanceof Error) caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain("POSTGRES_CONTROL_DB_URL");
    expect(caught?.message).toContain("credentials redacted");
    expect(caught?.message).not.toContain(secretPw);
  });
});
