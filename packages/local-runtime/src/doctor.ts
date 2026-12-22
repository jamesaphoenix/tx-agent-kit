import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { assertLocalEndpoint } from "@tx-agent-kit/runtime";
import { LocalDatabase } from "./database.ts";
import { LocalRuntimeError, WorktreeOwnershipError } from "./errors.ts";
import { LocalSeed, localStateDir } from "./seed.ts";
import {
  WorktreeState,
  devtoolsMcpUrlForPort,
  publicWorktreeContext,
  redactDatabaseUrls,
  type DevelopmentRuntime,
  type PublicWorktreeContext,
} from "./state.ts";

export type DoctorCheckStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorCheckStatus;
  readonly message: string;
  readonly detail?: string | undefined;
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

export interface DoctorReport {
  readonly ok: boolean;
  readonly root: string;
  readonly checks: readonly DoctorCheck[];
  readonly summary: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly snapshot: RuntimeStatusSnapshot;
}

export interface LocalDoctorService {
  readonly readStatusSnapshot: (
    root: string,
    persona?: string,
  ) => Effect.Effect<
    RuntimeStatusSnapshot,
    WorktreeOwnershipError | LocalRuntimeError
  >;
  readonly runDoctor: (
    root: string,
  ) => Effect.Effect<DoctorReport, WorktreeOwnershipError | LocalRuntimeError>;
}

export class LocalDoctor extends Context.Service<
  LocalDoctor,
  LocalDoctorService
>()("@tx-agent-kit/local-runtime/doctor/LocalDoctor") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const seed = yield* LocalSeed;
      const database = yield* LocalDatabase;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const http = yield* HttpClient.HttpClient;

      const probeUrlReachable = (url: string): Effect.Effect<boolean, never> =>
        http
          .execute(HttpClientRequest.get(url))
          .pipe(
            Effect.timeout(Duration.millis(1500)),
            Effect.map((response) => response.status > 0 && response.status < 500),
            Effect.catch(() => Effect.succeed(false)),
          );

      const readStatusSnapshot = (
        root: string,
        persona = "owner",
      ): Effect.Effect<
        RuntimeStatusSnapshot,
        WorktreeOwnershipError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          const execution = yield* state.readExecutionConfiguration(root);
          const worktree = Option.getOrUndefined(
            yield* state.readWorktreeContext(root),
          );
          const runtime = Option.getOrUndefined(
            yield* state.readActiveRuntime(root),
          );
          const personaContext = Option.getOrUndefined(
            yield* seed.readPersonaContext(root, persona),
          );
          const owned = yield* database
            .readWorktreeDatabase(root)
            .pipe(
              Effect.map(Option.getOrUndefined),
              Effect.catch(() => Effect.succeed(undefined)),
            );
          const postgresUrls = runtime?.postgresUrls ?? owned?.urls;
          const postgresSchema = runtime?.dbSchema ?? worktree?.schema ?? null;
          const devtoolsMcpPort =
            runtime?.devtoolsMcpPort ?? worktree?.ports.devtoolsMcp ?? null;

          return {
            mode: "local" as const,
            root,
            state: path.join(root, "state"),
            worktreeId: runtime?.worktreeId ?? worktree?.id ?? null,
            postgresSchema,
            dbSchema: postgresSchema,
            postgresUrls: postgresUrls ? redactDatabaseUrls(postgresUrls) : null,
            apiUrl:
              runtime?.apiUrl ??
              runtime?.api ??
              (worktree ? `http://127.0.0.1:${worktree.ports.api}` : null),
            webUrl:
              runtime?.webUrl ??
              runtime?.web ??
              (worktree ? `http://localhost:${worktree.ports.web}` : null),
            devtoolsMcpPort,
            devtoolsMcpUrl:
              runtime?.devtoolsMcpUrl ??
              (devtoolsMcpPort !== null
                ? devtoolsMcpUrlForPort(devtoolsMcpPort)
                : null),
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

      const runDoctor = (
        root: string,
      ): Effect.Effect<
        DoctorReport,
        WorktreeOwnershipError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          // 100% read-only diagnostics: never mutate DB, locks, or files.
          const checks: DoctorCheck[] = [];
          const snapshot = yield* readStatusSnapshot(root);

          checks.push(
            snapshot.worktree
              ? {
                  id: "worktree-context",
                  status: "pass",
                  message: `Worktree ${snapshot.worktree.id} registered (api=${snapshot.worktree.ports.api}, web=${snapshot.worktree.ports.web}).`,
                }
              : {
                  id: "worktree-context",
                  status: "warn",
                  message:
                    "Worktree state/worktree.json has not been initialized yet.",
                  detail: "Run pnpm infra:ensure or pnpm dev to initialize.",
                },
          );

          const secretsPath = path.join(localStateDir(root), "dev.env");
          const secretsExists = yield* fs
            .exists(secretsPath)
            .pipe(Effect.catch(() => Effect.succeed(false)));
          checks.push(
            secretsExists
              ? {
                  id: "local-secrets",
                  status: "pass",
                  message: "Local AUTH_SECRET descriptor exists in state/postgres/dev.env.",
                }
              : {
                  id: "local-secrets",
                  status: "warn",
                  message: "state/postgres/dev.env not yet generated.",
                  detail:
                    "Created automatically by pnpm cli dev seed or pnpm dev.",
                },
          );

          checks.push(...(yield* database.checkWorktreeDatabase(root)));

          checks.push(
            snapshot.seeded
              ? {
                  id: "local-seed",
                  status: "pass",
                  message: `Local owner seeded (org=${snapshot.organization}, workspace=${snapshot.workspace}).`,
                }
              : {
                  id: "local-seed",
                  status: "warn",
                  message: "Local owner persona has not been seeded yet.",
                  detail: "Run pnpm cli dev seed to seed local personas.",
                },
          );

          if (snapshot.runtime && snapshot.worktree) {
            const { id: worktreeId } = snapshot.worktree;
            const apiTarget = snapshot.runtime.apiUrl ?? snapshot.runtime.api;
            const webTarget = snapshot.runtime.webUrl ?? snapshot.runtime.web;
            const apiHealthy = yield* Effect.tryPromise({
              try: () =>
                assertLocalEndpoint(apiTarget, worktreeId),
              catch: () =>
                new LocalRuntimeError({
                  code: "API_UNHEALTHY",
                  message: "API health probe failed",
                }),
            }).pipe(
              Effect.as(true),
              Effect.catch(() => Effect.succeed(false)),
            );
            checks.push(
              apiHealthy
                ? {
                    id: "dev-runtime",
                    status: "pass",
                    message: `Development runtime active (API ${apiTarget}, Web ${webTarget}).`,
                  }
                : {
                    id: "dev-runtime",
                    status: "fail",
                    message: `Runtime PID ${snapshot.runtime.pid} is alive, but ${apiTarget}/api/health did not match worktree ${snapshot.worktree.id}.`,
                  },
            );
            if (snapshot.devtoolsMcpUrl) {
              const devtoolsReachable = yield* probeUrlReachable(
                snapshot.devtoolsMcpUrl,
              );
              checks.push(
                devtoolsReachable
                  ? {
                      id: "devtools-mcp",
                      status: "pass",
                      message: `Effect UI DevTools MCP reachable at ${snapshot.devtoolsMcpUrl}.`,
                    }
                  : {
                      id: "devtools-mcp",
                      status: "warn",
                      message: `DevTools MCP configured at ${snapshot.devtoolsMcpUrl} (waiting for web dev server).`,
                    },
              );
            }
          } else {
            checks.push({
              id: "dev-runtime",
              status: "warn",
              message: "No active development runtime in this worktree.",
              detail:
                "Run pnpm dev to launch Node API + Worker + Web + DevTools MCP.",
            });
          }

          const pass = checks.filter((c) => c.status === "pass").length;
          const warn = checks.filter((c) => c.status === "warn").length;
          const fail = checks.filter((c) => c.status === "fail").length;

          return {
            ok: fail === 0,
            root,
            checks,
            summary: { pass, warn, fail },
            snapshot,
          };
        });

      return { readStatusSnapshot, runDoctor };
    }),
  );
}
