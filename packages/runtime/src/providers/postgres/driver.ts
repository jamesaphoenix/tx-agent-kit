import {
  Pool,
  TypeOverrides,
  type PoolClient,
  type QueryConfig,
  type QueryResultRow,
} from "pg";
import type { SQL } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Cause, Effect } from "effect";
import { printLog } from "../../logger";
import { parameterSql } from "../../sql";

// Millisecond timestamps and credit amounts use bigint. Contracts restrict them to JS safe integers.
const parseInteger = (value: string) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new Error(
      "Postgres integer exceeds the JavaScript safe integer range",
    );
  return number;
};

// Postgres SUM(bigint) returns NUMERIC (OID 1700) with integer digits; parse exact safe integers
// while preserving decimal NUMERIC values as strings without throwing.
export const parseNumeric = (value: string) => {
  if (/^-?\d+$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  return value;
};

const queryTypes = new TypeOverrides();
queryTypes.setTypeParser(20, parseInteger);
queryTypes.setTypeParser(1700, parseNumeric);

interface BatchQuery {
  toSQL: () => Pick<ReturnType<SQL["toQuery"]>, "sql" | "params">;
}

export type DatabaseClient = NodePgDatabase & {
  batch: (queries: readonly BatchQuery[]) => Promise<void>;
};

export type DatabaseUrls = Readonly<
  Record<"CONTROL_DB" | "SHARD_0" | "SHARD_1", string>
>;

export interface DatabaseEnv {
  readonly CONTROL_DB: DatabaseBinding;
  readonly SHARD_0: DatabaseBinding;
  readonly SHARD_1: DatabaseBinding;
}

/** The databases with tenant data, by the id that the tenant directory stores. */
export const shardBindings = (
  env: DatabaseEnv,
): Readonly<Record<string, DatabaseBinding>> => ({
  "shard-0": env.SHARD_0,
  "shard-1": env.SHARD_1,
});

export const authDatabaseProvider = "pg";

class Statement {
  constructor(
    readonly database: DatabaseBinding,
    readonly source: string,
    readonly values: (
      | string
      | number
      | boolean
      | null
      | Date
      | Uint8Array
    )[] = [],
  ) {}
  bind(...values: (string | number | boolean | null | Date | Uint8Array)[]) {
    return new Statement(this.database, this.source, values);
  }
  async all<T extends QueryResultRow = QueryResultRow>() {
    return {
      results: (
        await this.database.pool.query<T>({
          text: parameterSql(this.source),
          values: this.values,
          types: queryTypes,
        })
      ).rows,
    };
  }
  async first<T extends QueryResultRow = QueryResultRow>() {
    return (await this.all<T>()).results[0] ?? null;
  }
  async run() {
    const result = await this.database.pool.query({
      text: parameterSql(this.source),
      values: this.values,
      types: queryTypes,
    });
    return { meta: { changes: result.rowCount ?? 0 } };
  }
}

const MAX_TRANSACTION_RETRIES = 20;

// Transactions that collided and retry at once collide again, until every retry is spent. A
// random wait, growing with each attempt, spreads them out.
const waitBeforeRetry = (retry: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, Math.random() * Math.min(5 * 2 ** retry, 250));
  });

type WriteLog = (entry: Effect.Effect<void>) => void;

export class DatabaseBinding {
  readonly client: DatabaseClient;
  /** The pool opens another connection when it needs one, so this is all that anybody notices. */
  private readonly lost: (error: Error) => void;
  constructor(
    readonly pool: Pool,
    log: WriteLog = printLog,
  ) {
    this.lost = (error) =>
      log(Effect.logWarning("A database connection was lost", Cause.fail(error)));
    // Without a listener, losing a connection that waits for work would end the process.
    pool.on("error", this.lost);
    this.client = Object.assign(drizzle({ client: pool }), {
      batch: async (queries: readonly BatchQuery[]) => {
        await this.transaction(async (connection) => {
          for (const query of queries) {
            const { sql, params } = query.toSQL();
            await connection.query(sql, params);
          }
        });
      },
    });
  }
  prepare(source: string) {
    return new Statement(this, source);
  }
  /** Runs `use` on a connection of its own. One that breaks meanwhile is not used again. */
  async withConnection<A>(
    use: (connection: PoolClient, broke: (error: Error) => void) => Promise<A>,
  ): Promise<A> {
    const connection = await this.pool.connect();
    let broken: Error | undefined;
    const onError = (error: Error) => {
      broken ??= error;
    };
    connection.on("error", onError);
    try {
      return await use(connection, onError);
    } finally {
      connection.off("error", onError);
      connection.release(broken);
      if (broken) this.lost(broken);
    }
  }
  /** `enter` is sent together with BEGIN. */
  async transaction<A>(
    action: (connection: PoolClient) => Promise<A>,
    enter?: QueryConfig,
  ): Promise<A> {
    for (let retry = 0; ; retry++) {
      try {
        return await this.withConnection(async (connection, broke) => {
          try {
            await Promise.all([
              connection.query("BEGIN ISOLATION LEVEL SERIALIZABLE"),
              enter && connection.query(enter),
            ]);
            const value = await action(connection);
            await connection.query("COMMIT");
            return value;
          } catch (error) {
            await connection.query("ROLLBACK").catch(broke);
            throw error;
          }
        });
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? error.code
            : undefined;
        if (
          retry >= MAX_TRANSACTION_RETRIES ||
          (code !== "40001" && code !== "40P01")
        )
          throw error;
      }
      // After the release, so a waiting transaction does not hold a pooled connection.
      await waitBeforeRetry(retry);
    }
  }

  async batch(statements: readonly Statement[]) {
    return this.transaction(async (connection) => {
      const results = [];
      for (const statement of statements) {
        if (statement.database !== this)
          throw new Error("A batch cannot span databases");
        const result = await connection.query({
          text: parameterSql(statement.source),
          values: statement.values,
          types: queryTypes,
        });
        results.push({
          results: result.rows,
          meta: { changes: result.rowCount ?? 0 },
        });
      }
      return results;
    });
  }
}

/** A pool that runs each query as `enter` says, on a connection of the shard. */
const enteredPool = (shard: DatabaseBinding, enter: QueryConfig) =>
  Object.assign(new Pool(), {
    query: (query: QueryConfig, values = query.values) =>
      shard.withConnection(async (connection) => {
        // All at once, so this waits for Postgres no more often than the query alone would.
        const sent = [
          connection.query("BEGIN"),
          connection.query(enter),
          connection.query(query, values),
          connection.query("COMMIT"),
        ] as const;
        await Promise.allSettled(sent);
        return (await Promise.all(sent))[2];
      }),
    connect: () =>
      Promise.reject(new Error("Use the transaction or batch of the binding")),
  });

class TenantBinding extends DatabaseBinding {
  constructor(
    private readonly shard: DatabaseBinding,
    private readonly enter: QueryConfig,
  ) {
    super(enteredPool(shard, enter));
  }
  override transaction<A>(action: (connection: PoolClient) => Promise<A>) {
    return this.shard.transaction(action, this.enter);
  }
}

/**
 * A shard as one organization sees it: Postgres hides the rows of all others and refuses to write
 * them, also when a query forgets its filter. Until the transaction ends, the connection has a role
 * that the `tenant_isolation` policies apply to. `pnpm db:migrate` makes both.
 */
export const forTenant = (
  shard: DatabaseBinding,
  tenantId: string,
): DatabaseBinding =>
  new TenantBinding(shard, {
    text: "SELECT set_config('app.tenant_id', $1, true), set_config('role', session_user || '_tenant', true)",
    values: [tenantId],
  });

export const connect = (binding: DatabaseBinding): DatabaseClient =>
  binding.client;

export function openDatabaseBindings(urls: DatabaseUrls, log?: WriteLog) {
  const bindings = new Map<string, DatabaseBinding>();
  const database = (url: string) => {
    let existing = bindings.get(url);
    if (!existing) {
      existing = new DatabaseBinding(
        new Pool({
          connectionString: url,
          max: 5,
          types: queryTypes,
          connectionTimeoutMillis: 10000,
          // Sends a query without waiting for the one before it on the same connection.
          pipeline: true,
        }),
        log,
      );
      bindings.set(url, existing);
    }
    return existing;
  };
  const env: DatabaseEnv = {
    CONTROL_DB: database(urls.CONTROL_DB),
    SHARD_0: database(urls.SHARD_0),
    SHARD_1: database(urls.SHARD_1),
  };
  return {
    env,
    dispose: async () => {
      await Promise.all(
        [...bindings.values()].map((binding) => binding.pool.end()),
      );
    },
  };
}

export const sqlLeastFunction = "LEAST";
export const sqlGreatestFunction = "GREATEST";
