import { createHash } from "node:crypto";
import { createServer } from "node:net";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  ManagedRuntime,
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
} from "./errors.ts";
import {
  atomicWriteJson,
  decodeJsonText,
  readFileIfExists,
} from "./files.ts";
import { commandOutput } from "./process.ts";

export const DEFAULT_API_PORT = 4000;
export const DEFAULT_WEB_PORT = 3310;
export const DEFAULT_DISPATCHER_PORT = 14311;
export const DEFAULT_DEVTOOLS_MCP_PORT = 4774;

export const devtoolsMcpUrlForPort = (port: number): string =>
  `http://127.0.0.1:${port}/mcp`;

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

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return causeCode(error) === "EPERM";
  }
};

/** The preferred port, or any free one when it is taken. */
export const availablePort = (
  preferred: number,
): Effect.Effect<number, LocalRuntimeError> =>
  Effect.callback<number, LocalRuntimeError>((resume) => {
    const server = createServer();
    server.once("error", (error) => {
      const code = causeCode(error);
      if (code === "EADDRINUSE" && preferred !== 0) {
        resume(availablePort(0));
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
        atomicWriteJson(
          fs,
          path.join(root, "state"),
          "runtime.json",
          DevelopmentRuntimeSchema,
          redactRuntime(runtime),
        );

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
        atomicWriteJson(
          fs,
          path.join(root, "state"),
          "worktree.json",
          WorktreeContextSchema,
          context,
        );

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
      };
    }),
  );
}

const nodeRuntime = ManagedRuntime.make(
  WorktreeState.Live.pipe(Layer.provideMerge(NodeServices.layer)),
);
const runState = <A, E>(
  use: (state: WorktreeStateService) => Effect.Effect<A, E>,
): Promise<A> => nodeRuntime.runPromise(WorktreeState.use(use));

// Promise versions for scripts, usable without loading this package's index.
export const repositoryIdentity = (root: string) =>
  runState((state) => state.repositoryIdentity(root));

export const activeRuntime = (root: string) =>
  runState((state) =>
    state.readActiveRuntime(root).pipe(Effect.map(Option.getOrUndefined)),
  );

export const readWorktreeContext = (root: string) =>
  runState((state) =>
    state.readWorktreeContext(root).pipe(Effect.map(Option.getOrUndefined)),
  );

export const assertWorktreeAvailable = (root: string) =>
  runState((state) => state.assertWorktreeAvailable(root));
