// Test-only: an environment on the databases that vitest.integration.config.ts prepared.
import { Pool } from "pg";
import { openNodeAppEnv } from "./env";
import { DatabaseBinding } from "./providers/postgres/driver";

/** Nothing listens here, so a unit test that queries a database fails at once. */
const OFFLINE_URL = "postgres://offline@127.0.0.1:1/offline";

const opened = openNodeAppEnv({
  urls: {
    CONTROL_DB: process.env.TEST_CONTROL_DB_URL ?? OFFLINE_URL,
    SHARD_0: process.env.TEST_SHARD_0_URL ?? OFFLINE_URL,
    SHARD_1: process.env.TEST_SHARD_1_URL ?? OFFLINE_URL,
  },
});

/** Never holds a setting of the shell the tests run in, so no test can use somebody's real keys. */
export const env = opened.env;

export const closeTestDatabases = opened.dispose;

/** A binding for tests that must not reach Postgres. */
export const offlineDatabase = (): DatabaseBinding =>
  new DatabaseBinding(new Pool({ connectionString: OFFLINE_URL }));
