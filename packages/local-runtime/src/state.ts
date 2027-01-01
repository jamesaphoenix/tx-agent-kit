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
  isPlatformNotFound,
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
const decodeRuntime = Schema.decodeOption(Schema.fromJsonString(DevelopmentRuntimeSchema));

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
  ) => Effect.Effect<Option.Option<DevelopmentRuntime>, LocalRuntimeFailure>;
  /** Whether `pnpm dev` runs in this checkout, or a command works on its data. */
  readonly isWorktreeInUse: (
    root: string,
  ) => Effect.Effect<boolean, LocalRuntimeFailure>;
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
            Effect.catchIf(isPlatformNotFound, () => Effect.succeed(undefined)),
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
          const context = Option.getOrUndefined(yield* readWorktreeContext(root));
          const answers =
            context &&
            (yield* Effect.isSuccess(
              Effect.tryPromise(() =>
                assertLocalEndpoint(worktreeUrls(context.ports).apiUrl, context.id),
              ),
            ));
          return answers || (yield* isLockHeld(path.join(root, "state/dev")));
        });

      const readActiveRuntime = (root: string) =>
        Effect.gen(function* () {
          const text = yield* readFileIfExists(fs, path.join(root, "state/runtime.json"));
          const runtime = Option.flatMap(text, decodeRuntime);
          // After a kill or a restart, another program can have the same process id.
          return Option.isSome(runtime) &&
            runtime.value.root === root &&
            isProcessAlive(runtime.value.pid) &&
            (yield* isDevRunning(root))
            ? runtime
            : Option.none<DevelopmentRuntime>();
        });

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
          { directory: path.join(root, "state"), name: "runtime.json" },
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
              ({ message }) =>
                new WorktreeOwnershipError({
                  root: identity.root,
                  message: `${message}. ${NOT_THIS_CHECKOUT}`,
                }),
            ),
          );
          const verified = yield* validateWorktreeContext(parsed, identity);
          return Option.some(verified);
        });

      const writeWorktreeContext = (root: string, context: WorktreeContext) =>
        atomicWriteJson(
          fs,
          { directory: path.join(root, "state"), name: "worktree.json" },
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
