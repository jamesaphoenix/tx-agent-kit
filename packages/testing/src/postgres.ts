import { Effect, Schema } from "effect";
import type * as Scope from "effect/Scope";
import { Client } from "pg";

const SAFE_TEST_SCHEMA_RE = /^test_[a-z0-9_]{1,58}$/;
const SAFE_PG_IDENTIFIER_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const PG_MAX_IDENTIFIER_LENGTH = 63;

export class PostgresTestError extends Schema.TaggedError<PostgresTestError>()(
  "PostgresTestError",
  {
    message: Schema.String,
    schemaName: Schema.optional(Schema.String),
  },
) {}

export interface IsolatedTestSchema {
  readonly schemaName: string;
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

/** Quotes a PostgreSQL identifier safely using SQL double-quote escaping. */
export function quotePgIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** Returns true only for isolated test schema names starting with `test_`. */
export function isSafeTestSchemaName(schemaName: string): boolean {
  return SAFE_TEST_SCHEMA_RE.test(schemaName);
}

/** Generates a unique PostgreSQL-safe schema name always prefixed with `test_`. */
export function makeIsolatedSchemaName(prefix?: string): string {
  const randomSuffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const rawPrefix = (prefix ?? "")
    .toLowerCase()
    .replace(/^test_+/i, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  // Budget: "test_" (5) + "_" (1) + suffix (12) = 18 chars when prefix is present.
  const maxPrefixLength = PG_MAX_IDENTIFIER_LENGTH - 5 - 1 - randomSuffix.length;
  const trimmedPrefix = rawPrefix.slice(0, maxPrefixLength).replace(/_+$/g, "");
  return trimmedPrefix.length > 0
    ? `test_${trimmedPrefix}_${randomSuffix}`
    : `test_${randomSuffix}`;
}

function stripSearchPathOption(existingOptions: string): string {
  return existingOptions
    .replace(/-c\s+search_path=(?:"[^"]*"|\S+)/g, "")
    .replace(/--search_path=(?:"[^"]*"|\S+)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Returns a PostgreSQL connection URL scoped to `schemaName` via startup `options`.
 * Preserves existing query parameters and non-search_path options.
 */
export function withTestSchemaUrl(baseUrl: string, schemaName: string): string {
  const safeName = SAFE_PG_IDENTIFIER_RE.test(schemaName)
    ? schemaName
    : makeIsolatedSchemaName(schemaName);
  const url = new URL(baseUrl);
  const existingOptions = url.searchParams.get("options") ?? "";
  const remaining = stripSearchPathOption(existingOptions);
  const searchPathFlag = `-c search_path=${quotePgIdentifier(safeName)}`;
  const combined =
    remaining.length > 0 ? `${remaining} ${searchPathFlag}` : searchPathFlag;
  url.searchParams.set("options", combined);
  return url.toString();
}

async function runAdminQuery(adminUrl: string, statement: string): Promise<void> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/**
 * Creates an isolated `test_*` schema in a real PostgreSQL instance and returns
 * its scoped URL and an idempotent cleanup handle.
 */
export async function createIsolatedTestSchema(
  adminUrl: string,
  prefix?: string,
): Promise<IsolatedTestSchema> {
  const schemaName = makeIsolatedSchemaName(prefix);
  const quoted = quotePgIdentifier(schemaName);
  await runAdminQuery(adminUrl, `CREATE SCHEMA IF NOT EXISTS ${quoted}`);
  const databaseUrl = withTestSchemaUrl(adminUrl, schemaName);
  let dropped = false;
  const drop = async (): Promise<void> => {
    if (dropped) return;
    dropped = true;
    await dropIsolatedTestSchema(adminUrl, schemaName);
  };
  return {
    schemaName,
    databaseUrl,
    drop,
    [Symbol.asyncDispose]: drop,
  };
}

/**
 * Drops an isolated `test_*` schema with CASCADE. Refuses any schema name that
 * does not match the `test_*` safety pattern (e.g. `public` or `pg_*`).
 */
export async function dropIsolatedTestSchema(
  adminUrl: string,
  schemaName: string,
): Promise<void> {
  if (!isSafeTestSchemaName(schemaName)) {
    return Promise.reject(
      new PostgresTestError({
        schemaName,
        message: `Refusing to drop non-test schema "${schemaName}". Schema name must match ${SAFE_TEST_SCHEMA_RE.source}.`,
      }),
    );
  }
  const quoted = quotePgIdentifier(schemaName);
  await runAdminQuery(adminUrl, `DROP SCHEMA IF EXISTS ${quoted} CASCADE`);
}

/**
 * Effect-native scoped acquisition for an isolated real PostgreSQL test schema.
 * Always drops the schema on scope exit (success, failure, or interruption).
 */
export function isolatedTestSchemaEffect(
  adminUrl: string,
  prefix?: string,
): Effect.Effect<IsolatedTestSchema, PostgresTestError, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () => createIsolatedTestSchema(adminUrl, prefix),
      catch: (cause) =>
        Schema.is(PostgresTestError)(cause)
          ? cause
          : new PostgresTestError({
              message:
                cause instanceof Error
                  ? cause.message
                  : "Failed to create isolated Postgres test schema",
            }),
    }),
    (isolated) =>
      Effect.promise(() => isolated.drop()).pipe(Effect.catchDefect(() => Effect.void)),
  );
}
