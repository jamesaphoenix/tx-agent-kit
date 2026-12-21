import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { NodeServices } from "@effect/platform-node";
import {
  LocalRuntimeError,
  WorktreeOwnershipError,
  causeCode,
  causeMessage,
  isPlatformNotFound,
} from "./errors.ts";
import { commandOutput } from "./process.ts";

export const DEFAULT_API_PORT = 4000;
export const DEFAULT_WEB_PORT = 3310;
export const DEFAULT_DISPATCHER_PORT = 14311;
export const DEFAULT_DEVTOOLS_MCP_PORT = 4774;

export const devtoolsMcpUrlForPort = (port: number): string =>
  `http://127.0.0.1:${port}/mcp`;

export const sharedPostgresContainerName = (project: string): string =>
  `tx-agent-kit-shared-${project}`;

export const WorktreePortsSchema = Schema.Struct({
  api: Schema.Int,
  web: Schema.Int,
  dispatcher: Schema.Int,
  devtoolsMcp: Schema.optional(Schema.Int),
});
export type WorktreePorts = typeof WorktreePortsSchema.Type;

export const WorktreeContextSchema = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  project: Schema.String,
  root: Schema.String,
  primary: Schema.String,
  prefix: Schema.String,
  schema: Schema.String,
  token: Schema.String,
  ports: WorktreePortsSchema,
});
export type WorktreeContext = typeof WorktreeContextSchema.Type;

export const DevelopmentRuntimeSchema = Schema.Struct({
  version: Schema.optional(Schema.Literal(1)),
  root: Schema.String,
  pid: Schema.Int,
  worktreeId: Schema.optional(Schema.String),
  api: Schema.String,
  web: Schema.String,
  apiUrl: Schema.optional(Schema.String),
  webUrl: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  devtoolsMcpPort: Schema.optional(Schema.Int),
  devtoolsMcpUrl: Schema.optional(Schema.String),
  dbSchema: Schema.optional(Schema.String),
  postgresUrls: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  workers: Schema.optional(Schema.Array(Schema.String)),
});
export type DevelopmentRuntime = typeof DevelopmentRuntimeSchema.Type;

export const LocalPersonaContextSchema = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  tenantId: Schema.optional(Schema.String),
  workspaceId: Schema.optional(Schema.String),
});
export type LocalPersonaContext = typeof LocalPersonaContextSchema.Type;

export const WorktreePostgresSchema = Schema.Struct({
  version: Schema.Literal(2),
  container: Schema.String,
  root: Schema.String,
  schema: Schema.String,
  role: Schema.String,
  urls: Schema.Record(Schema.String, Schema.String),
});
export type WorktreePostgres = typeof WorktreePostgresSchema.Type;

export const ExecutionEnvironmentSchema = Schema.Struct({
  address: Schema.String,
  namespace: Schema.String,
  tls: Schema.Boolean,
  auth: Schema.Literals(["none", "api-key", "mtls"]),
  dispatcherUrl: Schema.String,
  apiUrl: Schema.String,
  queuePrefix: Schema.String,
  recoverySeconds: Schema.Number,
});

export const ExecutionConfigurationSchema = Schema.Struct({
  version: Schema.Literal(1),
  temporal: Schema.NullOr(Schema.Boolean),
  environments: Schema.Record(Schema.String, ExecutionEnvironmentSchema),
});
export type ExecutionConfiguration = typeof ExecutionConfigurationSchema.Type;

export const ObservabilityEnvironmentSchema = Schema.Struct({
  mode: Schema.Literals(["console", "local", "gcp", "off"]),
  endpoint: Schema.optional(Schema.String),
});

export const ObservabilityConfigurationSchema = Schema.Struct({
  version: Schema.Literal(1),
  environments: Schema.Record(Schema.String, ObservabilityEnvironmentSchema),
});
export type ObservabilityConfiguration =
  typeof ObservabilityConfigurationSchema.Type;

export interface RepositoryIdentity {
  readonly root: string;
  readonly primary: string;
  readonly project: string;
  readonly shared: string;
}

export interface PublicWorktreeContext {
  readonly id: string;
  readonly prefix: string;
  readonly schema: string;
  readonly ports: WorktreePorts;
}

export interface RuntimeStatusSnapshot {
  readonly mode: "local";
  readonly root: string;
  readonly state: string;
  readonly worktreeId: string | null;
  readonly postgresSchema: string | null;
  readonly dbSchema: string | null;
  readonly postgresUrls: Readonly<Record<string, string>> | null;
  readonly apiUrl: string | null;
  readonly webUrl: string | null;
  readonly devtoolsMcpPort: number | null;
  readonly devtoolsMcpUrl: string | null;
  readonly workers: readonly string[];
  readonly runtime: DevelopmentRuntime | null;
  readonly worktree: PublicWorktreeContext | null;
  readonly persona: string;
  readonly organization: string | null;
  readonly workspace: string | null;
  readonly seeded: boolean;
  readonly temporal: boolean | null;
}

const LIBPQ_PASSWORD_RE =
  /(\bpassword\s*=\s*)(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[^\s&;,)'"]+)/gi;

const redactPostgresUrlToken = (token: string): string => {
  const schemeMatch = /^(postgres(?:ql)?:\/\/)/i.exec(token);
  if (!schemeMatch) return token;
  const scheme = schemeMatch[1];
  const rest = token.slice(scheme.length);
  const pathStart = rest.search(/[/?#]/);
  const authority = pathStart === -1 ? rest : rest.slice(0, pathStart);
  const suffix = pathStart === -1 ? "" : rest.slice(pathStart);
  const lastAt = authority.lastIndexOf("@");
  if (lastAt === -1) return token;
  const userInfo = authority.slice(0, lastAt);
  const hostPort = authority.slice(lastAt + 1);
  const firstColon = userInfo.indexOf(":");
  if (firstColon === -1 || firstColon === userInfo.length - 1) return token;
  const username = userInfo.slice(0, firstColon);
  return `${scheme}${username}:***@${hostPort}${suffix}`;
};

export const redactDatabaseUrl = (raw: string): string =>
  redactPostgresUrlToken(raw).replace(LIBPQ_PASSWORD_RE, "$1***");

export const redactDatabaseUrls = (
  urls: Readonly<Record<string, string>>,
): Record<string, string> => {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(urls)) {
    redacted[key] = redactDatabaseUrl(value);
  }
  return redacted;
};

export const redactDatabaseUrlsInText = (text: string): string =>
  text
    .replace(/\bpostgres(?:ql)?:\/\/[^\s"'`)>,;]+/gi, redactPostgresUrlToken)
    .replace(LIBPQ_PASSWORD_RE, "$1***");

const redactRuntime = (runtime: DevelopmentRuntime): DevelopmentRuntime =>
  runtime.postgresUrls
    ? {
        ...runtime,
        postgresUrls: redactDatabaseUrls(runtime.postgresUrls),
      }
    : runtime;

export const POSTGRES_BINDINGS = ["CONTROL_DB", "SHARD_0", "SHARD_1"] as const;
export type PostgresBinding = (typeof POSTGRES_BINDINGS)[number];

export const worktreeSuffix = (root: string): string =>
  createHash("sha256").update(root).digest("hex").slice(0, 10);

export const publicWorktreeContext = (
  context: WorktreeContext,
): PublicWorktreeContext => ({
  id: context.id,
  prefix: context.prefix,
  schema: context.schema,
  ports: context.ports,
});

export const localStateDir = (root: string): string => `${root}/state/postgres`;

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return causeCode(error) === "EPERM";
  }
};

const probePortOnce = (
  preferred: number,
): Effect.Effect<number, LocalRuntimeError> =>
  Effect.callback<number, LocalRuntimeError>((resume) => {
    const server = createServer();
    server.once("error", (error) => {
      const code = causeCode(error);
      if (code === "EADDRINUSE" && preferred !== 0) {
        resume(probePortOnce(0));
        return;
      }
      resume(
        Effect.fail(
          new LocalRuntimeError({
            code: code ?? "PORT_PROBE_FAILED",
            message: `Unable to probe port ${preferred}: ${error.message}`,
          }),
        ),
      );
    });
    server.listen(preferred, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => {
        resume(Effect.succeed(port));
      });
    });
    return Effect.sync(() => {
      server.close();
    });
  });

export const availablePort = (
  preferred: number,
): Effect.Effect<number, LocalRuntimeError> => probePortOnce(preferred);

const decodeJsonText = <S extends Schema.Top>(
  schema: S,
  text: string,
  label: string,
): Effect.Effect<S["Type"], LocalRuntimeError, S["DecodingServices"]> =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError(
      (error) =>
        new LocalRuntimeError({
          code: "INVALID_JSON",
          message: `Invalid ${label}: ${error.message}`,
        }),
    ),
  );

const encodeJsonText = <S extends Schema.Top>(
  schema: S,
  value: S["Type"],
  label: string,
  space?: number,
): Effect.Effect<string, LocalRuntimeError, S["EncodingServices"]> =>
  Schema.encodeEffect(Schema.fromJsonString(schema, space ? { space } : {}))(
    value,
  ).pipe(
    Effect.mapError(
      (error) =>
        new LocalRuntimeError({
          code: "JSON_ENCODE_FAILED",
          message: `Failed to encode ${label}: ${error.message}`,
        }),
    ),
  );

const readFileIfExists = (
  fs: FileSystem.FileSystem,
  filePath: string,
): Effect.Effect<Option.Option<string>, LocalRuntimeError> =>
  fs.readFileString(filePath, "utf8").pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      isPlatformNotFound(error)
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(
            new LocalRuntimeError({
              code: "FS_READ_FAILED",
              message: `Failed to read ${filePath}: ${error.message}`,
            }),
          ),
    ),
  );

const atomicWriteText = (
  fs: FileSystem.FileSystem,
  filePath: string,
  text: string,
): Effect.Effect<void, LocalRuntimeError> =>
  Effect.gen(function* () {
    const suffix = Buffer.from(randomBytes(6)).toString("hex");
    const temporary = `${filePath}.${suffix}.tmp`;
    yield* fs
      .writeFileString(temporary, text, { mode: 0o600, flag: "wx" })
      .pipe(
        Effect.mapError(
          (error) =>
            new LocalRuntimeError({
              code: "FS_WRITE_FAILED",
              message: `Failed to write temporary file ${temporary}: ${error.message}`,
            }),
        ),
      );
    yield* fs.rename(temporary, filePath).pipe(
      Effect.tapError(() =>
        fs.remove(temporary, { force: true }).pipe(Effect.ignore),
      ),
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "FS_RENAME_FAILED",
            message: `Failed to replace ${filePath}: ${error.message}`,
          }),
      ),
    );
  });

const isValidLoopbackApi = (urlText: string): boolean => {
  try {
    return new URL(urlText).hostname === "127.0.0.1";
  } catch {
    return false;
  }
};

const validateWorktreeContext = (
  value: WorktreeContext,
  identity: RepositoryIdentity,
): Effect.Effect<WorktreeContext, WorktreeOwnershipError> => {
  const valid =
    value.version === 1 &&
    value.root === identity.root &&
    value.primary === identity.primary &&
    value.project === identity.project &&
    /^[a-f0-9]{24}$/.test(value.id) &&
    value.schema === `wt_${value.id}` &&
    value.prefix === `tx-${identity.project}-${value.id}` &&
    /^[a-f0-9]{64}$/.test(value.token) &&
    [value.ports.api, value.ports.web, value.ports.dispatcher].every(
      (port) => Number.isInteger(port) && port >= 1024 && port <= 65535,
    ) &&
    (value.ports.devtoolsMcp === undefined ||
      (Number.isInteger(value.ports.devtoolsMcp) &&
        value.ports.devtoolsMcp >= 1024 &&
        value.ports.devtoolsMcp <= 65535));
  return valid
    ? Effect.succeed(value)
    : Effect.fail(
        new WorktreeOwnershipError({
          root: identity.root,
          message:
            "Invalid worktree resource ownership; do not copy state between checkouts",
        }),
      );
};

const validateWorktreePostgres = (
  value: WorktreePostgres,
  context: WorktreeContext | undefined,
  root: string,
): Effect.Effect<WorktreePostgres, WorktreeOwnershipError> => {
  if (!context) {
    return Effect.fail(
      new WorktreeOwnershipError({
        root,
        message: "Invalid worktree database ownership",
      }),
    );
  }
  const urlsValid = POSTGRES_BINDINGS.every((binding) => {
    const raw = value.urls[binding];
    if (!raw) return false;
    try {
      const parsed = new URL(raw);
      return (
        parsed.username === context.schema &&
        /^[a-f0-9]{64}$/.test(parsed.password) &&
        parsed.search === "" &&
        parsed.hash === "" &&
        parsed.pathname === `/${binding.toLowerCase()}` &&
        ["127.0.0.1", "localhost"].includes(parsed.hostname)
      );
    } catch {
      return false;
    }
  });
  const valid =
    value.version === 2 &&
    value.root === context.root &&
    value.schema === context.schema &&
    value.role === context.schema &&
    value.container === sharedPostgresContainerName(context.project) &&
    urlsValid;
  return valid
    ? Effect.succeed(value)
    : Effect.fail(
        new WorktreeOwnershipError({
          root,
          message: "Invalid worktree database ownership",
        }),
      );
};

export interface WorktreeStateService {
  readonly repositoryRoot: (
    cwd?: string,
  ) => Effect.Effect<string, LocalRuntimeError>;
  readonly repositoryIdentity: (
    root: string,
  ) => Effect.Effect<RepositoryIdentity, LocalRuntimeError>;
  readonly readExecutionConfiguration: (
    root: string,
  ) => Effect.Effect<ExecutionConfiguration, LocalRuntimeError>;
  readonly readObservabilityConfiguration: (
    root: string,
  ) => Effect.Effect<ObservabilityConfiguration, LocalRuntimeError>;
  readonly readActiveRuntime: (
    root: string,
  ) => Effect.Effect<Option.Option<DevelopmentRuntime>, never>;
  readonly writeActiveRuntime: (
    root: string,
    runtime: DevelopmentRuntime,
  ) => Effect.Effect<void, LocalRuntimeError>;
  readonly removeActiveRuntime: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeError>;
  readonly assertWorktreeAvailable: (
    root: string,
  ) => Effect.Effect<void, WorktreeOwnershipError | LocalRuntimeError>;
  readonly readWorktreeContext: (
    root: string,
  ) => Effect.Effect<
    Option.Option<WorktreeContext>,
    WorktreeOwnershipError | LocalRuntimeError
  >;
  readonly writeWorktreeContext: (
    root: string,
    context: WorktreeContext,
  ) => Effect.Effect<void, LocalRuntimeError>;
  readonly readWorktreePostgres: (
    root: string,
  ) => Effect.Effect<
    Option.Option<WorktreePostgres>,
    WorktreeOwnershipError | LocalRuntimeError
  >;
  readonly readPersonaContext: (
    root: string,
    persona: string,
  ) => Effect.Effect<Option.Option<LocalPersonaContext>, LocalRuntimeError>;
  readonly writePersonaContext: (
    root: string,
    persona: string,
    context: LocalPersonaContext,
  ) => Effect.Effect<void, LocalRuntimeError>;
  readonly readStatusSnapshot: (
    root: string,
    persona?: string,
  ) => Effect.Effect<
    RuntimeStatusSnapshot,
    WorktreeOwnershipError | LocalRuntimeError
  >;
}

export class WorktreeState extends Context.Service<
  WorktreeState,
  WorktreeStateService
>()("@tx-agent-kit/local-runtime/state/WorktreeState") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const gitOutput = (
        cwd: string,
        args: readonly string[],
      ): Effect.Effect<string, LocalRuntimeError> =>
        commandOutput(spawner, ChildProcess.make("git", [...args], { cwd })).pipe(
          Effect.mapError(
            (error) =>
              new LocalRuntimeError({
                code: "GIT_FAILED",
                message: `git ${args.join(" ")} failed in ${cwd}: ${error.message}`,
              }),
          ),
          Effect.flatMap(({ exitCode, stdout, stderr }) => {
            const out = stdout.trim();
            if (exitCode === 0 && out.length > 0) return Effect.succeed(out);
            const reason =
              exitCode === 0 ? "printed nothing" : `exited with code ${exitCode}`;
            return Effect.fail(
              new LocalRuntimeError({
                code: "GIT_FAILED",
                message: `git ${args.join(" ")} ${reason} in ${cwd}: ${stderr.trim()}`,
              }),
            );
          }),
        );

      const repositoryRoot = (
        cwd = process.cwd(),
      ): Effect.Effect<string, LocalRuntimeError> =>
        gitOutput(cwd, ["rev-parse", "--show-toplevel"]);

      const repositoryIdentity = (
        root: string,
      ): Effect.Effect<RepositoryIdentity, LocalRuntimeError> =>
        Effect.gen(function* () {
          const canonicalRoot = yield* fs.realPath(root).pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_REALPATH_FAILED",
                  message: `Failed to resolve ${root}: ${error.message}`,
                }),
            ),
          );
          const commonDir = yield* gitOutput(canonicalRoot, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ]);
          const primary = yield* fs.realPath(path.dirname(commonDir)).pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_REALPATH_FAILED",
                  message: `Failed to resolve primary checkout: ${error.message}`,
                }),
            ),
          );
          const project = createHash("sha256")
            .update(primary)
            .digest("hex")
            .slice(0, 12);
          return {
            root: canonicalRoot,
            primary,
            project,
            shared: path.join(primary, "state/shared"),
          };
        });

      const readExecutionConfiguration = (
        root: string,
      ): Effect.Effect<ExecutionConfiguration, LocalRuntimeError> =>
        Effect.gen(function* () {
          const filePath = path.join(root, "execution.config.json");
          const raw = yield* readFileIfExists(fs, filePath);
          if (Option.isNone(raw)) {
            return { version: 1 as const, temporal: null, environments: {} };
          }
          return yield* decodeJsonText(
            ExecutionConfigurationSchema,
            raw.value,
            "execution.config.json",
          );
        });

      const readObservabilityConfiguration = (
        root: string,
      ): Effect.Effect<ObservabilityConfiguration, LocalRuntimeError> =>
        Effect.gen(function* () {
          const filePath = path.join(root, "observability.config.json");
          const raw = yield* readFileIfExists(fs, filePath);
          if (Option.isNone(raw)) {
            return { version: 1 as const, environments: {} };
          }
          return yield* decodeJsonText(
            ObservabilityConfigurationSchema,
            raw.value,
            "observability.config.json",
          );
        });

      const readActiveRuntime = (
        root: string,
      ): Effect.Effect<Option.Option<DevelopmentRuntime>, never> =>
        Effect.gen(function* () {
          const filePath = path.join(root, "state/runtime.json");
          const raw = yield* readFileIfExists(fs, filePath);
          if (Option.isNone(raw)) return Option.none<DevelopmentRuntime>();
          const runtime = yield* decodeJsonText(
            DevelopmentRuntimeSchema,
            raw.value,
            "state/runtime.json",
          );
          const apiTarget = runtime.apiUrl ?? runtime.api;
          if (
            runtime.root !== root ||
            !isProcessAlive(runtime.pid) ||
            !isValidLoopbackApi(apiTarget)
          ) {
            return Option.none<DevelopmentRuntime>();
          }
          return Option.some(redactRuntime(runtime));
        }).pipe(
          Effect.catch(() => Effect.succeed(Option.none<DevelopmentRuntime>())),
        );

      const writeActiveRuntime = (
        root: string,
        runtime: DevelopmentRuntime,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.gen(function* () {
          const stateDir = path.join(root, "state");
          yield* fs
            .makeDirectory(stateDir, { recursive: true, mode: 0o700 })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_MKDIR_FAILED",
                    message: `Failed to create ${stateDir}: ${error.message}`,
                  }),
              ),
            );
          const sanitized = redactRuntime(runtime);
          const encoded = yield* encodeJsonText(
            DevelopmentRuntimeSchema,
            sanitized,
            "state/runtime.json",
          );
          yield* atomicWriteText(
            fs,
            path.join(stateDir, "runtime.json"),
            `${encoded}\n`,
          );
        });

      const removeActiveRuntime = (
        root: string,
      ): Effect.Effect<void, LocalRuntimeError> =>
        fs.remove(path.join(root, "state/runtime.json"), { force: true }).pipe(
          Effect.mapError(
            (error) =>
              new LocalRuntimeError({
                code: "FS_REMOVE_FAILED",
                message: `Failed to remove state/runtime.json: ${error.message}`,
              }),
          ),
        );

      const assertWorktreeAvailable = (
        root: string,
      ): Effect.Effect<void, WorktreeOwnershipError | LocalRuntimeError> =>
        Effect.gen(function* () {
          const removingPath = path.join(root, "state/removing.json");
          const exists = yield* fs.exists(removingPath).pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_ACCESS_FAILED",
                  message: `Failed to check ${removingPath}: ${error.message}`,
                }),
            ),
          );
          if (exists) {
            return yield* new WorktreeOwnershipError({
              root,
              message:
                "This worktree is being removed; finish or retry removal before starting it",
            });
          }
        });

      const readWorktreeContext = (
        root: string,
      ): Effect.Effect<
        Option.Option<WorktreeContext>,
        WorktreeOwnershipError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          const identity = yield* repositoryIdentity(root);
          const raw = yield* readFileIfExists(
            fs,
            path.join(identity.root, "state/worktree.json"),
          );
          if (Option.isNone(raw)) return Option.none<WorktreeContext>();
          const parsed = yield* decodeJsonText(
            WorktreeContextSchema,
            raw.value,
            "state/worktree.json",
          ).pipe(
            Effect.mapError(
              () =>
                new WorktreeOwnershipError({
                  root: identity.root,
                  message:
                    "Invalid worktree resource ownership; do not copy state between checkouts",
                }),
            ),
          );
          const verified = yield* validateWorktreeContext(parsed, identity);
          return Option.some(verified);
        });

      const writeWorktreeContext = (
        root: string,
        context: WorktreeContext,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.gen(function* () {
          const stateDir = path.join(root, "state");
          yield* fs
            .makeDirectory(stateDir, { recursive: true, mode: 0o700 })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_MKDIR_FAILED",
                    message: `Failed to create ${stateDir}: ${error.message}`,
                  }),
              ),
            );
          const encoded = yield* encodeJsonText(
            WorktreeContextSchema,
            context,
            "state/worktree.json",
          );
          yield* atomicWriteText(
            fs,
            path.join(stateDir, "worktree.json"),
            `${encoded}\n`,
          );
        });

      const readWorktreePostgres = (
        root: string,
      ): Effect.Effect<
        Option.Option<WorktreePostgres>,
        WorktreeOwnershipError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          const raw = yield* readFileIfExists(
            fs,
            path.join(root, "state/worktree-postgres.json"),
          );
          if (Option.isNone(raw)) return Option.none<WorktreePostgres>();
          const parsed = yield* decodeJsonText(
            WorktreePostgresSchema,
            raw.value,
            "state/worktree-postgres.json",
          ).pipe(
            Effect.mapError(
              () =>
                new WorktreeOwnershipError({
                  root,
                  message:
                    "Legacy Postgres data retained or invalid worktree-postgres.json; see docs/WORKTREES.md",
                }),
            ),
          );
          const contextOpt = yield* readWorktreeContext(root);
          const verified = yield* validateWorktreePostgres(
            parsed,
            Option.getOrUndefined(contextOpt),
            root,
          );
          return Option.some(verified);
        });

      const readPersonaContext = (
        root: string,
        persona: string,
      ): Effect.Effect<Option.Option<LocalPersonaContext>, LocalRuntimeError> =>
        Effect.gen(function* () {
          const filePath = path.join(
            root,
            "state/postgres",
            `${persona}-context.json`,
          );
          const raw = yield* readFileIfExists(fs, filePath);
          if (Option.isNone(raw)) return Option.none<LocalPersonaContext>();
          const parsed = yield* decodeJsonText(
            LocalPersonaContextSchema,
            raw.value,
            `${persona}-context.json`,
          );
          return Option.some(parsed);
        });

      const writePersonaContext = (
        root: string,
        persona: string,
        context: LocalPersonaContext,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.gen(function* () {
          const dir = path.join(root, "state/postgres");
          yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_MKDIR_FAILED",
                  message: `Failed to create ${dir}: ${error.message}`,
                }),
            ),
          );
          const encoded = yield* encodeJsonText(
            LocalPersonaContextSchema,
            context,
            `${persona}-context.json`,
            2,
          );
          yield* atomicWriteText(
            fs,
            path.join(dir, `${persona}-context.json`),
            `${encoded}\n`,
          );
        });

      const readStatusSnapshot = (
        root: string,
        persona = "owner",
      ): Effect.Effect<
        RuntimeStatusSnapshot,
        WorktreeOwnershipError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          const execution = yield* readExecutionConfiguration(root);
          const worktreeOpt = yield* readWorktreeContext(root);
          const runtimeOpt = yield* readActiveRuntime(root);
          const personaOpt = yield* readPersonaContext(root, persona);
          const worktreePostgresOpt = yield* readWorktreePostgres(root).pipe(
            Effect.catch(() => Effect.succeed(Option.none<WorktreePostgres>())),
          );

          const worktree = Option.getOrUndefined(worktreeOpt);
          const runtime = Option.getOrUndefined(runtimeOpt);
          const personaContext = Option.getOrUndefined(personaOpt);
          const worktreePostgres = Option.getOrUndefined(worktreePostgresOpt);

          const apiUrl =
            runtime?.apiUrl ??
            runtime?.api ??
            (worktree ? `http://127.0.0.1:${worktree.ports.api}` : null);
          const webUrl =
            runtime?.webUrl ??
            runtime?.web ??
            (worktree ? `http://localhost:${worktree.ports.web}` : null);
          const devtoolsMcpPort =
            runtime?.devtoolsMcpPort ?? worktree?.ports.devtoolsMcp ?? null;
          const devtoolsMcpUrl =
            runtime?.devtoolsMcpUrl ??
            (devtoolsMcpPort !== null
              ? devtoolsMcpUrlForPort(devtoolsMcpPort)
              : null);
          const postgresSchema =
            runtime?.dbSchema ??
            worktreePostgres?.schema ??
            worktree?.schema ??
            null;
          const postgresUrls = runtime?.postgresUrls
            ? redactDatabaseUrls(runtime.postgresUrls)
            : worktreePostgres?.urls
              ? redactDatabaseUrls(worktreePostgres.urls)
              : null;
          const worktreeId = runtime?.worktreeId ?? worktree?.id ?? null;

          return {
            mode: "local" as const,
            root,
            state: path.join(root, "state"),
            worktreeId,
            postgresSchema,
            dbSchema: postgresSchema,
            postgresUrls,
            apiUrl,
            webUrl,
            devtoolsMcpPort,
            devtoolsMcpUrl,
            workers: runtime?.workers ?? [],
            runtime: runtime ?? null,
            worktree: worktree ? publicWorktreeContext(worktree) : null,
            persona,
            organization: personaContext?.tenantId ?? null,
            workspace: personaContext?.workspaceId ?? null,
            seeded: Boolean(personaContext?.tenantId),
            temporal: execution.temporal,
          };
        });

      return {
        repositoryRoot,
        repositoryIdentity,
        readExecutionConfiguration,
        readObservabilityConfiguration,
        readActiveRuntime,
        writeActiveRuntime,
        removeActiveRuntime,
        assertWorktreeAvailable,
        readWorktreeContext,
        writeWorktreeContext,
        readWorktreePostgres,
        readPersonaContext,
        writePersonaContext,
        readStatusSnapshot,
      };
    }),
  );
}

const WorktreeStateNodeLayer = WorktreeState.Live.pipe(
  Layer.provide(NodeServices.layer),
);

/** Convenience bridge for worktree lifecycle scripts that expect Promise returns. */
export const activeRuntime = async (
  root: string,
): Promise<DevelopmentRuntime | undefined> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const runtime = yield* state.readActiveRuntime(root);
      return Option.getOrUndefined(runtime);
    }).pipe(Effect.provide(WorktreeStateNodeLayer)),
  );

/** Convenience bridge for worktree lifecycle scripts that expect Promise returns. */
export const availablePortPromise = async (
  preferred: number,
): Promise<number> =>
  Effect.runPromise(
    availablePort(preferred).pipe(
      Effect.mapError((error) => causeMessage(error)),
    ),
  );
