import { createHmac, createSecretKey, randomBytes } from "node:crypto";
import {
  Cause,
  Console,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Result,
  Schedule,
  Schema,
} from "effect";
import { Pool } from "pg";
import { errorText, printLog, type DatabaseUrls } from "@tx-agent-kit/runtime";
import { fail, pass, warn, type DoctorCheck } from "./checks.ts";
import {
  LocalRuntimeError,
  WorktreeOwnershipError,
  causeCode,
  type LocalRuntimeFailure,
} from "./errors.ts";
import { atomicWriteJson, readFileIfExists } from "./files.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import {
  WorktreeState,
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
const decodeWorktreeDatabase = Schema.decodeOption(
  Schema.fromJsonString(WorktreeDatabaseSchema),
);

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
export const runSql = (connectionString: string, statements: readonly string[]) =>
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
          // Without a listener, losing the connection between two statements would end this process.
          created.on("error", (error) =>
            printLog(Effect.logWarning("A database connection was lost", Cause.fail(error))),
          );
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
              message: `Postgres failed: ${errorText(cause)}`,
              details: causeCode(cause),
            }),
        });
    }),
  );

/** A server that has just started takes a moment to answer. */
export const waitForServer = (url: string, patience: Duration.Input = "30 seconds") =>
  runSql(url, ["SELECT 1"]).pipe(
    Effect.retry(
      Schedule.spaced("100 millis").pipe(Schedule.upTo({ duration: patience })),
    ),
    Effect.mapError(
      ({ message }) =>
        new LocalRuntimeError({
          code: "POSTGRES_TIMEOUT",
          message: `Shared Postgres did not become ready. ${message}`,
        }),
    ),
  );

/** CREATE DATABASE and CREATE ROLE have no IF NOT EXISTS, so "already exists" counts as done. */
const createOnce = (connectionString: string, statement: string) =>
  runSql(connectionString, [statement]).pipe(
    Effect.catchIf(
      ({ details }) => details === "42P04" || details === "42710",
      () => Effect.void,
    ),
  );

const dropSchemas = (server: SharedServer, schema: string) =>
  Effect.forEach(
    BINDINGS,
    (binding) =>
      runSql(databaseUrl(server, databaseOf(binding)), [
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      ]),
    { discard: true },
  );

/** The role owns this schema, finds its tables without a prefix and can use no other schema. */
const createSchema = (schema: string, database: string) => [
  "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
  `CREATE SCHEMA IF NOT EXISTS "${schema}" AUTHORIZATION "${schema}"`,
  `ALTER ROLE "${schema}" IN DATABASE ${database} SET search_path TO "${schema}"`,
];

const worktreeDatabaseUrl = (
  server: SharedServer,
  schema: string,
  password: string,
  binding: Binding,
) => {
  const url = new URL(databaseUrl(server, databaseOf(binding)));
  url.username = schema;
  url.password = password;
  return url.toString();
};

const warnDatabaseNotStopped = ({ message }: LocalRuntimeFailure) =>
  Effect.as(Effect.logWarning(`No database was stopped. ${message}`), "");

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
  /** Fails when `pnpm infra:ensure` has not created this worktree's part of the database yet. */
  readonly databaseUrls: (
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
        atomicWriteJson(
          fs,
          { directory: identity.shared, name: "postgres.json" },
          SharedServerSchema,
          server,
        );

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
            yield* waitForServer(admin);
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
          const value = decodeWorktreeDatabase(text.value);
          const context = yield* state.readWorktreeContext(root);
          return Option.isSome(value) &&
            Option.isSome(context) &&
            isOwnDatabase(value.value, context.value)
            ? value
            : yield* notOurs(
                root,
                "Invalid worktree database ownership. Delete state/worktree-postgres.json to give this checkout a schema of its own",
              );
        });

      const provisionWorktreeDatabase = (
        root: string,
        context: WorktreeContext,
        identity: RepositoryIdentity,
      ) =>
        Effect.gen(function* () {
          const { schema } = context;
          // Read first, so nothing starts for a worktree whose descriptor is wrong.
          const previous = yield* readWorktreeDatabase(root);
          const server = yield* startServer(identity);
          // The same each time, so a lost descriptor can be written again.
          const password = Option.isSome(previous)
            ? new URL(previous.value.urls.CONTROL_DB).password
            : createHmac("sha256", createSecretKey(context.token, "hex"))
                .update(`postgres:${context.project}:${context.id}`)
                .digest("hex");
          const admin = databaseUrl(server, "postgres");
          yield* createOnce(
            admin,
            `CREATE ROLE "${schema}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`,
          );
          // The migrations would make this one, but this login may not create roles.
          yield* createOnce(admin, `CREATE ROLE "${schema}_tenant"`);
          yield* runSql(admin, [`GRANT "${schema}_tenant" TO "${schema}"`]);
          for (const database of BINDINGS.map(databaseOf))
            yield* runSql(databaseUrl(server, database), createSchema(schema, database));
          const value: WorktreeDatabase = {
            container: server.container,
            root: context.root,
            role: schema,
            schema,
            urls: {
              CONTROL_DB: worktreeDatabaseUrl(server, schema, password, "CONTROL_DB"),
              SHARD_0: worktreeDatabaseUrl(server, schema, password, "SHARD_0"),
              SHARD_1: worktreeDatabaseUrl(server, schema, password, "SHARD_1"),
            },
          };
          yield* atomicWriteJson(
            fs,
            { directory: path.join(root, "state"), name: "worktree-postgres.json" },
            WorktreeDatabaseSchema,
            value,
          );
          return value;
        });

      const ensureWorktreeDatabase = (root: string) =>
        Effect.gen(function* () {
          const context = yield* infra.ensureWorktreeContext(root);
          return yield* infra.withSharedLock(root, "postgres", (identity) =>
            provisionWorktreeDatabase(root, context, identity),
          );
        });

      const runOnStartedServer = <E>(
        identity: RepositoryIdentity,
        schema: string,
        action: (server: SharedServer, schema: string) => Effect.Effect<void, E>,
      ) =>
        Effect.gen(function* () {
          const server = yield* startServer(identity);
          yield* action(server, schema);
        });

      /** Runs an action on this worktree's own schemas, if it has them. Starts the server first. */
      const withOwnSchemas = <E>(
        root: string,
        action: (server: SharedServer, schema: string) => Effect.Effect<void, E>,
      ) =>
        Effect.gen(function* () {
          const owned = yield* readWorktreeDatabase(root);
          if (Option.isSome(owned))
            yield* infra.withSharedLock(root, "postgres", (identity) =>
              runOnStartedServer(identity, owned.value.schema, action),
            );
        });

      const resetWorktreeDatabase = (root: string) => withOwnSchemas(root, dropSchemas);

      const removeWorktreeDatabase = (root: string) =>
        withOwnSchemas(root, (server, schema) =>
          Effect.gen(function* () {
            yield* dropSchemas(server, schema);
            yield* runSql(databaseUrl(server, "postgres"), [
              `DROP ROLE IF EXISTS "${schema}_tenant", "${schema}"`,
            ]);
            yield* fs.remove(path.join(root, "state/worktree-postgres.json"));
          }),
        );

      const stopSharedDatabase = (root: string) =>
        infra.withSharedLock(root, "postgres", (identity) =>
          Effect.gen(function* () {
            // Fails in a copied project folder.
            yield* readServer(identity);
            // Found by its label, so that it also stops when the descriptor is gone.
            const label = `${LABEL}=${ownerLabel(identity)}`;
            const running = yield* docker("ps", "--quiet", "--filter", `label=${label}`).pipe(
              Effect.catch(warnDatabaseNotStopped),
            );
            if (running !== "") yield* docker("stop", ...running.split("\n"));
          }),
        );

      const databaseUrls = (root: string) =>
        readWorktreeDatabase(root).pipe(
          Effect.flatMap(
            Option.match({
              onSome: ({ urls }) => Effect.succeed(urls),
              onNone: () =>
                Effect.fail(
                  new LocalRuntimeError({
                    code: "POSTGRES_NOT_PROVISIONED",
                    message:
                      "Run pnpm infra:ensure to create this worktree's local Postgres schemas",
                  }),
                ),
            }),
          ),
        );

      const checkWorktreeDatabase = (root: string) =>
        Effect.gen(function* () {
          const id = "postgres-manifest";
          const owned = yield* Effect.result(readWorktreeDatabase(root));
          if (Result.isFailure(owned)) return [fail(id, owned.failure.message)];
          if (Option.isNone(owned.success))
            return [
              warn(
                id,
                "This worktree has no Postgres schemas yet.",
                "Run pnpm infra:ensure to create and migrate them.",
              ),
            ];
          const { schema, container, urls } = owned.success.value;
          const reached = yield* Effect.result(runSql(urls.CONTROL_DB, ["SELECT 1"]));
          return [
            pass(id, `This worktree uses the Postgres schema ${schema} on ${container}.`),
            Result.isSuccess(reached)
              ? pass("postgres-connectivity", `Postgres answers for schema ${schema}.`)
              : warn(
                  "postgres-connectivity",
                  `Postgres does not answer: ${reached.failure.message}`,
                  "Run pnpm infra:ensure to start its container.",
                ),
          ];
        });

      return {
        readWorktreeDatabase,
        ensureWorktreeDatabase,
        resetWorktreeDatabase,
        removeWorktreeDatabase,
        stopSharedDatabase,
        databaseUrls,
        checkWorktreeDatabase,
      };
    }),
  );
}
