import { createHash } from "node:crypto";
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
import { assertLocalEndpoint } from "@tx-agent-kit/runtime";
import { check } from "proper-lockfile";
import {
  LocalRuntimeError,
  WorktreeOwnershipError,
  causeCode,
  type LocalRuntimeFailure,
} from "./errors.ts";
import {
  atomicWriteJson,
  decodeJsonText,
  readFileIfExists,
} from "./files.ts";
import { commandOutput } from "./process.ts";

export const DEFAULT_API_PORT = 4000;
export const DEFAULT_WEB_PORT = 3310;
export const DEFAULT_DEVTOOLS_MCP_PORT = 4774;

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 }));
export const WorktreePortsSchema = Schema.Struct({
  api: Port,
  web: Port,
  devtoolsMcp: Port,
});
export type WorktreePorts = typeof WorktreePortsSchema.Type;

/** Where the processes of a worktree with these ports listen. */
export const worktreeUrls = ({ api, web, devtoolsMcp }: WorktreePorts) => ({
  apiUrl: `http://127.0.0.1:${api}`,
  webUrl: `http://localhost:${web}`,
  devtoolsMcpUrl: `http://127.0.0.1:${devtoolsMcp}/mcp`,
});

/** state/worktree.json: what belongs to this checkout and to no other. */
export const WorktreeContextSchema = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  project: Schema.String,
  root: Schema.String,
  primary: Schema.String,
  /** The Postgres schema in each of the three databases. */
  schema: Schema.String,
  token: Schema.String,
  ports: WorktreePortsSchema,
});
export type WorktreeContext = typeof WorktreeContextSchema.Type;

/** The settings that the API, the worker and the CLI of a worktree run with. */
export const worktreeSettings = (context: WorktreeContext, authSecret: string) => ({
  ENVIRONMENT: "local" as const,
  APP_URL: worktreeUrls(context.ports).webUrl,
  AUTH_SECRET: authSecret,
  DEFAULT_SHARD: "shard-0",
  WORKTREE_ID: context.id,
  ENABLED_MODULES: process.env.ENABLED_MODULES ?? "",
  SYSTEM_ADMIN_EMAILS: process.env.SYSTEM_ADMIN_EMAILS ?? "",
});

/** state/runtime.json: exists while `pnpm dev` runs in this checkout, or after it was killed. */
export const DevelopmentRuntimeSchema = Schema.Struct({
  root: Schema.String,
  pid: Schema.Int,
  startedAt: Schema.String,
  services: Schema.Array(Schema.String),
});
export type DevelopmentRuntime = typeof DevelopmentRuntimeSchema.Type;

export interface RepositoryIdentity {
  readonly root: string;
  readonly primary: string;
  readonly project: string;
  readonly shared: string;
}

export interface PublicWorktreeContext {
  readonly id: string;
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

export const worktreeSuffix = (root: string): string =>
  createHash("sha256").update(root).digest("hex").slice(0, 10);

export const publicWorktreeContext = (
  context: WorktreeContext,
): PublicWorktreeContext => ({
  id: context.id,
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

const NOT_THIS_CHECKOUT =
  "Invalid worktree resource ownership; do not copy state between checkouts. Delete state/worktree.json to set this one up again";

const validateWorktreeContext = (
  value: WorktreeContext,
  identity: RepositoryIdentity,
): Effect.Effect<WorktreeContext, WorktreeOwnershipError> => {
  const valid =
    value.root === identity.root &&
    value.primary === identity.primary &&
    value.project === identity.project &&
    /^[a-f0-9]{24}$/.test(value.id) &&
    value.schema === `wt_${value.id}` &&
    /^[a-f0-9]{64}$/.test(value.token);
  return valid
    ? Effect.succeed(value)
    : Effect.fail(
        new WorktreeOwnershipError({
          root: identity.root,
          message: NOT_THIS_CHECKOUT,
        }),
      );
};

export interface WorktreeStateService {
  readonly repositoryRoot: (
    cwd?: string,
  ) => Effect.Effect<string, LocalRuntimeFailure>;
  readonly repositoryIdentity: (
    root: string,
  ) => Effect.Effect<RepositoryIdentity, LocalRuntimeFailure>;
  /** The `pnpm dev` that runs in this checkout, also while it is paused. */
  readonly readActiveRuntime: (
    root: string,
  ) => Effect.Effect<Option.Option<DevelopmentRuntime>>;
  /** Whether `pnpm dev` runs in this checkout, or a command works on its data. */
  readonly isWorktreeInUse: (root: string) => Effect.Effect<boolean>;
  readonly writeActiveRuntime: (
    root: string,
    runtime: DevelopmentRuntime,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  readonly removeActiveRuntime: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  readonly assertWorktreeAvailable: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  readonly readWorktreeContext: (
    root: string,
  ) => Effect.Effect<Option.Option<WorktreeContext>, LocalRuntimeFailure>;
  readonly writeWorktreeContext: (
    root: string,
    context: WorktreeContext,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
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

      const gitOutput = (cwd: string, args: readonly string[]) =>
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

      const repositoryRoot = (cwd = process.cwd()) =>
        gitOutput(cwd, ["rev-parse", "--show-toplevel"]);

      const repositoryIdentity = (root: string) =>
        Effect.gen(function* () {
          const canonicalRoot = yield* fs.realPath(root);
          const commonDir = yield* gitOutput(canonicalRoot, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ]);
          const primary = yield* fs.realPath(path.dirname(commonDir));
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

      /** Whether a process holds a lock. One that was killed leaves it, but renews it no more. */
      const isLockHeld = (target: string) =>
        Effect.gen(function* () {
          const renewedAt = fs.stat(`${target}.lock`).pipe(
            Effect.map(({ mtime }) => Option.getOrUndefined(mtime)?.getTime()),
            Effect.orElseSucceed(() => undefined),
          );
          const first = yield* renewedAt;
          while (yield* Effect.promise(() => check(target, { realpath: false }))) {
            if ((yield* renewedAt) !== first) return true;
            yield* Effect.sleep("100 millis");
          }
          return false;
        });

      /** A paused `pnpm dev` loses its lock, but its API answers. One whose API hangs keeps it. */
      const isDevRunning = (root: string) =>
        Effect.gen(function* () {
          const { id, ports } = yield* Effect.fromOption(yield* readWorktreeContext(root));
          yield* Effect.tryPromise(() => assertLocalEndpoint(worktreeUrls(ports).apiUrl, id));
          return true;
        }).pipe(Effect.catch(() => isLockHeld(path.join(root, "state/dev"))));

      const readActiveRuntime = (root: string) =>
        Effect.gen(function* () {
          const filePath = path.join(root, "state/runtime.json");
          const raw = yield* readFileIfExists(fs, filePath);
          if (Option.isNone(raw)) return Option.none<DevelopmentRuntime>();
          const runtime = yield* decodeJsonText(
            DevelopmentRuntimeSchema,
            raw.value,
            "state/runtime.json",
          );
          // After a kill or a restart, another program can have the same process id.
          return runtime.root === root &&
            isProcessAlive(runtime.pid) &&
            (yield* isDevRunning(root))
            ? Option.some(runtime)
            : Option.none<DevelopmentRuntime>();
        }).pipe(
          Effect.catch(() => Effect.succeed(Option.none<DevelopmentRuntime>())),
        );

      const isWorktreeInUse = (root: string) =>
        Effect.gen(function* () {
          return (
            Option.isSome(yield* readActiveRuntime(root)) ||
            (yield* isLockHeld(path.join(root, "state/dev"))) ||
            (yield* isLockHeld(path.join(root, "state")))
          );
        });

      const writeActiveRuntime = (root: string, runtime: DevelopmentRuntime) =>
        atomicWriteJson(
          fs,
          path.join(root, "state"),
          "runtime.json",
          DevelopmentRuntimeSchema,
          runtime,
        );

      const removeActiveRuntime = (root: string) =>
        fs.remove(path.join(root, "state/runtime.json"), { force: true });

      const assertWorktreeAvailable = (root: string) =>
        Effect.gen(function* () {
          if (yield* fs.exists(path.join(root, "state/removing.json")))
            return yield* new WorktreeOwnershipError({
              root,
              message:
                "This worktree is being removed; finish or retry removal before starting it",
            });
        });

      const readWorktreeContext = (root: string) =>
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
                  message: NOT_THIS_CHECKOUT,
                }),
            ),
          );
          const verified = yield* validateWorktreeContext(parsed, identity);
          return Option.some(verified);
        });

      const writeWorktreeContext = (root: string, context: WorktreeContext) =>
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
        readActiveRuntime,
        isWorktreeInUse,
        writeActiveRuntime,
        removeActiveRuntime,
        assertWorktreeAvailable,
        readWorktreeContext,
        writeWorktreeContext,
      };
    }),
  );
}
