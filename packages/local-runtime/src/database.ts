import { createHmac, createSecretKey, randomBytes } from "node:crypto";
import {
  Console,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";
import { Pool } from "pg";
import type { DatabaseUrls } from "@tx-agent-kit/runtime";
import type { DoctorCheck } from "./doctor.ts";
import {
  LocalRuntimeError,
  WorktreeOwnershipError,
  causeCode,
  causeMessage,
  type LocalRuntimeFailure,
} from "./errors.ts";
import { atomicWriteJson, readFileIfExists } from "./files.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import {
  WorktreeState,
  redactDatabaseUrlsInText,
  type RepositoryIdentity,
  type WorktreeContext,
} from "./state.ts";

const BINDINGS = ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const;
type Binding = (typeof BINDINGS)[number];
const databaseOf = (binding: Binding) => binding.toLowerCase();

/** state/shared/postgres.json: the one server that every worktree of this repository uses. */
const SharedServerSchema = Schema.Struct({
  container: Schema.String,
  root: Schema.String,
  project: Schema.String,
  base: Schema.String,
});
type SharedServer = typeof SharedServerSchema.Type;
const decodeSharedServer = Schema.decodeOption(
  Schema.fromJsonString(SharedServerSchema),
);

/** state/worktree-postgres.json: this worktree's schema and the role of the same name. */
const WorktreeDatabaseSchema = Schema.Struct({
  version: Schema.Literal(2),
  container: Schema.String,
  root: Schema.String,
  schema: Schema.String,
  role: Schema.String,
  urls: Schema.Struct({
    CONTROL_DB: Schema.String,
    SHARD_0: Schema.String,
    SHARD_1: Schema.String,
  }),
});
export type WorktreeDatabase = typeof WorktreeDatabaseSchema.Type;
const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));
const decodeWorktreeDatabase = Schema.decodeUnknownOption(WorktreeDatabaseSchema);
const isCurrentVersion = Schema.is(Schema.Struct({ version: Schema.Literal(2) }));

const LABEL = "tx-agent-kit.shared";
const ownerLabel = ({ project, primary }: RepositoryIdentity) => `${project}:${primary}`;
export const sharedPostgresContainerName = (project: string): string =>
  `tx-agent-kit-shared-${project}`;
const PASSWORD = /^[a-f0-9]{64}$/;

const notOurs = (root: string, message: string) =>
  new WorktreeOwnershipError({ root, message });

const databaseUrl = (server: SharedServer, database: string) => {
  const url = new URL(server.base);
  url.pathname = `/${database}`;
  return url.toString();
};

const isOwnServer = (server: SharedServer, identity: RepositoryIdentity) => {
  if (!URL.canParse(server.base)) return false;
  const url = new URL(server.base);
  return (
    server.project === identity.project &&
    server.root === identity.primary &&
    server.container === sharedPostgresContainerName(identity.project) &&
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    url.hostname === "127.0.0.1" &&
    url.username === "postgres" &&
    PASSWORD.test(url.password) &&
    ["", "/"].includes(url.pathname) &&
    url.search === "" &&
    url.hash === ""
  );
};

const isOwnDatabase = (value: WorktreeDatabase, context: WorktreeContext) =>
  value.root === context.root &&
  value.schema === context.schema &&
  value.role === context.schema &&
  value.container === sharedPostgresContainerName(context.project) &&
  BINDINGS.every((binding) => {
    if (!URL.canParse(value.urls[binding])) return false;
    const url = new URL(value.urls[binding]);
    return (
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      url.username === context.schema &&
      PASSWORD.test(url.password) &&
      url.pathname === `/${databaseOf(binding)}` &&
      url.search === "" &&
      url.hash === ""
    );
  });

/** Runs statements in turn on one connection. Errors leave out the SQL: it can hold a password. */
const runSql = (connectionString: string, statements: readonly string[]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const pool = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const created = new Pool({
            connectionString,
            max: 1,
            connectionTimeoutMillis: 5_000,
            statement_timeout: 15_000,
            lock_timeout: 3_000,
          });
          // Without a listener, losing an idle connection would end this process.
          created.on("error", () => {});
          return created;
        }),
        (created) => Effect.promise(() => created.end()),
      );
      for (const statement of statements)
        yield* Effect.tryPromise({
          try: () => pool.query(statement),
          catch: (cause) =>
            new LocalRuntimeError({
              code: "POSTGRES_FAILED",
              message: `Local Postgres failed: ${causeMessage(cause)}`,
              details: causeCode(cause),
            }),
        });
    }),
  );

/** CREATE DATABASE and CREATE ROLE have no IF NOT EXISTS, so "already exists" counts as done. */
const createOnce = (connectionString: string, statement: string) =>
  runSql(connectionString, [statement]).pipe(
    Effect.catchIf(
      ({ details }) => details === "42P04" || details === "42710",
      () => Effect.void,
    ),
  );

const dropSchema = (schema: string) => `DROP SCHEMA IF EXISTS "${schema}" CASCADE`;
/** The role owns this schema, finds its tables without a prefix and can use no other schema. */
const createSchema = (schema: string, database: string) => [
  "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
  `CREATE SCHEMA IF NOT EXISTS "${schema}" AUTHORIZATION "${schema}"`,
  `ALTER ROLE "${schema}" IN DATABASE ${database} SET search_path TO "${schema}"`,
];

export interface LocalDatabaseService {
  readonly readWorktreeDatabase: (
    root: string,
  ) => Effect.Effect<Option.Option<WorktreeDatabase>, LocalRuntimeFailure>;
  /** Starts the server every worktree shares and gives this worktree its own part of it. */
  readonly ensureWorktreeDatabase: (
    root: string,
  ) => Effect.Effect<WorktreeDatabase, LocalRuntimeFailure>;
  /** Deletes this worktree's data. The next migration creates its tables again. */
  readonly resetWorktreeDatabase: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  /** Deletes everything this worktree owns. Works while the worktree is removed. */
  readonly removeWorktreeDatabase: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  /** Stops the server every worktree shares. Its data stays. */
  readonly stopSharedDatabase: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  /** Puts the connection URLs in process.env, where the scripts look for them. */
  readonly configureLocalDatabaseEnv: (
    root: string,
  ) => Effect.Effect<DatabaseUrls, LocalRuntimeFailure>;
  readonly checkWorktreeDatabase: (
    root: string,
  ) => Effect.Effect<readonly DoctorCheck[]>;
}

/** One Postgres container per repository, with a schema and a role for each worktree. */
export class LocalDatabase extends Context.Service<
  LocalDatabase,
  LocalDatabaseService
>()("@tx-agent-kit/local-runtime/database/LocalDatabase") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const infra = yield* LocalInfra;
      const state = yield* WorktreeState;
      const processes = yield* ProcessSupervisor;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const docker = (...args: readonly string[]) =>
        processes.runCommandOutput("docker", args);

      const readServer = (identity: RepositoryIdentity) =>
        Effect.gen(function* () {
          const text = yield* readFileIfExists(
            fs,
            path.join(identity.shared, "postgres.json"),
          );
          if (Option.isNone(text)) return Option.none<SharedServer>();
          const server = decodeSharedServer(text.value);
          return Option.isSome(server) && isOwnServer(server.value, identity)
            ? server
            : yield* notOurs(identity.primary, "Invalid shared Postgres origin ownership");
        });

      const writeServer = (identity: RepositoryIdentity, server: SharedServer) =>
        atomicWriteJson(fs, identity.shared, "postgres.json", SharedServerSchema, server);

      /** False when there is no container yet. Fails when its label names another owner. */
      const hasContainer = (identity: RepositoryIdentity) =>
        docker(
          "inspect",
          "--format",
          `{{index .Config.Labels "${LABEL}"}}`,
          sharedPostgresContainerName(identity.project),
        ).pipe(
          Effect.flatMap((label) =>
            label === ownerLabel(identity)
              ? Effect.succeed(true)
              : Effect.fail(notOurs(identity.primary, "Shared Postgres ownership mismatch")),
          ),
          Effect.catchTag("ProcessFailedError", (error) =>
            /No such (object|container)/i.test(error.message)
              ? Effect.succeed(false)
              : Effect.fail(error),
          ),
        );

      /** The password inside a container whose descriptor was lost. */
      const readPassword = (identity: RepositoryIdentity) =>
        docker(
          "inspect",
          "--format",
          "{{range .Config.Env}}{{println .}}{{end}}",
          sharedPostgresContainerName(identity.project),
        ).pipe(
          Effect.flatMap((environment) => {
            const password = /^POSTGRES_PASSWORD=([a-f0-9]{64})$/m.exec(environment)?.[1];
            return password === undefined
              ? Effect.fail(
                  notOurs(
                    identity.primary,
                    "Owned shared Postgres credentials are unavailable; restore its private descriptor",
                  ),
                )
              : Effect.succeed(password);
          }),
        );

      const startServer = (identity: RepositoryIdentity) =>
        Effect.gen(function* () {
          const saved = Option.getOrUndefined(yield* readServer(identity));
          const exists = yield* hasContainer(identity);
          const container = sharedPostgresContainerName(identity.project);
          const server: SharedServer = saved ?? {
            container,
            root: identity.primary,
            project: identity.project,
            base: `postgres://postgres:${exists ? yield* readPassword(identity) : randomBytes(32).toString("hex")}@127.0.0.1:5432`,
          };
          // Saved before the container starts, so setup can continue after a crash at any point.
          yield* writeServer(identity, server);
          if (!exists)
            yield* processes.runCommandOutput(
              "docker",
              [
                "run",
                "--detach",
                "--name",
                container,
                "--label",
                `${LABEL}=${ownerLabel(identity)}`,
                "--publish",
                "127.0.0.1::5432",
                "--env",
                "POSTGRES_PASSWORD",
                "postgres:17-alpine",
              ],
              { env: { POSTGRES_PASSWORD: new URL(server.base).password } },
            );
          yield* docker("start", container);
          // Docker picks another port each time the container starts.
          const address = yield* docker("port", container, "5432/tcp");
          const base = new URL(server.base);
          base.port = address.slice(address.lastIndexOf(":") + 1);
          const running = { ...server, base: base.toString() };
          yield* writeServer(identity, running);

          const admin = databaseUrl(running, "postgres");
          yield* Effect.gen(function* () {
            yield* runSql(admin, ["SELECT 1"]).pipe(
              Effect.retry(Schedule.spaced(Duration.millis(100))),
              Effect.timeout(Duration.seconds(30)),
              Effect.mapError(
                () =>
                  new LocalRuntimeError({
                    code: "POSTGRES_TIMEOUT",
                    message: "Shared Postgres did not become ready",
                  }),
              ),
            );
            for (const binding of BINDINGS)
              yield* createOnce(admin, `CREATE DATABASE ${databaseOf(binding)}`);
          }).pipe(
            Effect.tapError(() =>
              exists
                ? Effect.void
                : Console.error(
                    "Shared database retained for resumable setup; no other worktree was stopped",
                  ),
            ),
          );
          return running;
        });

      const readWorktreeDatabase = (root: string) =>
        Effect.gen(function* () {
          const text = yield* readFileIfExists(
            fs,
            path.join(root, "state/worktree-postgres.json"),
          );
          if (Option.isNone(text)) return Option.none<WorktreeDatabase>();
          const json = decodeJson(text.value);
          if (Option.isSome(json) && !isCurrentVersion(json.value))
            return yield* notOurs(
              root,
              "Legacy Postgres data retained. Explicitly reset this worktree's local database before shared-schema setup; see docs/WORKTREES.md",
            );
          const value = Option.flatMap(json, decodeWorktreeDatabase);
          const context = yield* state.readWorktreeContext(root);
          return Option.isSome(value) &&
            Option.isSome(context) &&
            isOwnDatabase(value.value, context.value)
            ? value
            : yield* notOurs(root, "Invalid worktree database ownership");
        });

      const ensureWorktreeDatabase = (root: string) =>
        Effect.gen(function* () {
          const context = yield* infra.ensureWorktreeContext(root);
          const { schema } = context;
          return yield* infra.withSharedLock(root, "postgres", (identity) =>
            Effect.gen(function* () {
              // Read first, so nothing starts for a worktree whose descriptor is wrong.
              const previous = yield* readWorktreeDatabase(root);
              const server = yield* startServer(identity);
              // The same each time, so a lost descriptor can be written again.
              const password = Option.isSome(previous)
                ? new URL(previous.value.urls.CONTROL_DB).password
                : createHmac("sha256", createSecretKey(context.token, "hex"))
                    .update(`postgres:${context.project}:${context.id}`)
                    .digest("hex");
              yield* createOnce(
                databaseUrl(server, "postgres"),
                `CREATE ROLE "${schema}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`,
              );
              for (const database of BINDINGS.map(databaseOf))
                yield* runSql(databaseUrl(server, database), createSchema(schema, database));
              const ownUrl = (binding: Binding) => {
                const url = new URL(databaseUrl(server, databaseOf(binding)));
                url.username = schema;
                url.password = password;
                return url.toString();
              };
              const value: WorktreeDatabase = {
                version: 2,
                container: server.container,
                root: context.root,
                role: schema,
                schema,
                urls: {
                  CONTROL_DB: ownUrl("CONTROL_DB"),
                  SHARD_0: ownUrl("SHARD_0"),
                  SHARD_1: ownUrl("SHARD_1"),
                },
              };
              yield* atomicWriteJson(
                fs,
                path.join(root, "state"),
                "worktree-postgres.json",
                WorktreeDatabaseSchema,
                value,
              );
              return value;
            }),
          );
        });

      /** Runs an action once the descriptor and the container's label both say the server is ours. */
      const withOwnServer = <A, E>(
        root: string,
        action: (server: SharedServer) => Effect.Effect<A, E>,
      ) =>
        infra.withSharedLock(root, "postgres", (identity) =>
          Effect.gen(function* () {
            const server = yield* readServer(identity);
            if (Option.isNone(server))
              return yield* new LocalRuntimeError({
                code: "SHARED_POSTGRES_MISSING",
                message:
                  "Shared Postgres descriptor is missing; run pnpm infra:ensure first.",
              });
            if (!(yield* hasContainer(identity)))
              return yield* notOurs(identity.primary, "Shared Postgres ownership mismatch");
            return yield* action(server.value);
          }),
        );

      /** Runs an action on this worktree's own schema, if it has one. */
      const withOwnSchema = <E>(
        root: string,
        action: (server: SharedServer, schema: string) => Effect.Effect<void, E>,
      ) =>
        Effect.gen(function* () {
          const owned = yield* readWorktreeDatabase(root);
          if (Option.isSome(owned))
            yield* withOwnServer(root, (server) => action(server, owned.value.schema));
        });

      const resetWorktreeDatabase = (root: string) =>
        withOwnSchema(root, (server, schema) =>
          Effect.gen(function* () {
            for (const database of BINDINGS.map(databaseOf))
              yield* runSql(databaseUrl(server, database), [
                dropSchema(schema),
                ...createSchema(schema, database),
              ]);
          }),
        );

      const removeWorktreeDatabase = (root: string) =>
        withOwnSchema(root, (server, schema) =>
          Effect.gen(function* () {
            for (const database of BINDINGS.map(databaseOf))
              yield* runSql(databaseUrl(server, database), [dropSchema(schema)]);
            yield* runSql(databaseUrl(server, "postgres"), [
              `DROP ROLE IF EXISTS "${schema}"`,
            ]);
            yield* fs.remove(path.join(root, "state/worktree-postgres.json")).pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_REMOVE_FAILED",
                    message: `Failed to remove state/worktree-postgres.json: ${error.message}`,
                  }),
              ),
            );
          }),
        );

      const stopSharedDatabase = (root: string) =>
        Effect.gen(function* () {
          const identity = yield* state.repositoryIdentity(root);
          if (Option.isSome(yield* readServer(identity)))
            yield* withOwnServer(root, ({ container }) => docker("stop", container));
        });

      const configureLocalDatabaseEnv = (root: string) =>
        Effect.gen(function* () {
          const owned = yield* readWorktreeDatabase(root);
          if (Option.isNone(owned))
            return yield* new LocalRuntimeError({
              code: "POSTGRES_NOT_PROVISIONED",
              message:
                "Run pnpm infra:ensure to create this worktree's local Postgres schemas",
            });
          const { urls } = owned.value;
          for (const binding of BINDINGS)
            process.env[`POSTGRES_${binding}_URL`] = urls[binding];
          process.env.CONTROL_DATABASE_URL = urls.CONTROL_DB;
          process.env.SHARD_0_DATABASE_URL = urls.SHARD_0;
          process.env.SHARD_1_DATABASE_URL = urls.SHARD_1;
          return urls;
        });

      const checkWorktreeDatabase = (root: string) =>
        Effect.gen(function* () {
          const id = "postgres-manifest";
          const owned = yield* readWorktreeDatabase(root).pipe(Effect.result);
          if (owned._tag === "Failure")
            return [{ id, status: "fail" as const, message: owned.failure.message }];
          if (Option.isNone(owned.success))
            return [
              {
                id,
                status: "warn" as const,
                message: "Worktree Postgres schemas are not provisioned yet.",
                detail: "Run pnpm infra:ensure to provision schemas and apply migrations.",
              },
            ];
          const { schema, container, urls } = owned.success.value;
          const reached = yield* runSql(urls.CONTROL_DB, ["SELECT 1"]).pipe(Effect.result);
          return [
            {
              id,
              status: "pass" as const,
              message: `Worktree Postgres schema ${schema} configured on ${container}.`,
            },
            reached._tag === "Success"
              ? {
                  id: "postgres-connectivity",
                  status: "pass" as const,
                  message: `Postgres control schema ${schema} is reachable (SELECT 1).`,
                }
              : {
                  id: "postgres-connectivity",
                  status: "warn" as const,
                  message: `Postgres control schema ${schema} is not currently reachable: ${redactDatabaseUrlsInText(reached.failure.message)}`,
                  detail:
                    "Run pnpm infra:ensure to start the shared Docker Postgres container.",
                },
          ];
        });

      return {
        readWorktreeDatabase,
        ensureWorktreeDatabase,
        resetWorktreeDatabase,
        removeWorktreeDatabase,
        stopSharedDatabase,
        configureLocalDatabaseEnv,
        checkWorktreeDatabase,
      };
    }),
  );
}
