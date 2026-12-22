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
import { Pool } from "pg";
import { assertLocalEndpoint } from "@tx-agent-kit/runtime";
import { LocalRuntimeError, WorktreeOwnershipError, causeMessage } from "./errors.ts";
import {
  WorktreeState,
  localStateDir,
  redactDatabaseUrlsInText,
  type RuntimeStatusSnapshot,
} from "./state.ts";

export type DoctorCheckStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorCheckStatus;
  readonly message: string;
  readonly detail?: string | undefined;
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

export type PostgresConnectivityProbe = (
  connectionString: string,
) => Effect.Effect<{ readonly ok: true } | { readonly ok: false; readonly message: string }, never>;

const defaultPostgresProbe: PostgresConnectivityProbe = (connectionString) =>
  Effect.scoped(
    Effect.gen(function* () {
      const pool = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const client = new Pool({
            connectionString,
            max: 1,
            connectionTimeoutMillis: 1_500,
            statement_timeout: 2_000,
          });
          client.on("error", () => {});
          return client;
        }),
        (client) =>
          Effect.tryPromise({
            try: () => client.end(),
            catch: () => undefined,
          }).pipe(Effect.ignore),
      );
      return yield* Effect.tryPromise({
        try: () => pool.query("SELECT 1"),
        catch: (cause) => causeMessage(cause),
      }).pipe(
        Effect.as({ ok: true as const }),
        Effect.catch((message) => Effect.succeed({ ok: false as const, message })),
      );
    }),
  );

export interface LocalDoctorService {
  readonly runDoctor: (
    root: string,
  ) => Effect.Effect<DoctorReport, WorktreeOwnershipError | LocalRuntimeError>;
}

export class LocalDoctor extends Context.Service<
  LocalDoctor,
  LocalDoctorService
>()("@tx-agent-kit/local-runtime/doctor/LocalDoctor") {
  static readonly makeLayer = (
    probePostgres: PostgresConnectivityProbe = defaultPostgresProbe,
  ) =>
    Layer.effect(
      this,
      Effect.gen(function* () {
        const state = yield* WorktreeState;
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

        const runDoctor = (
          root: string,
        ): Effect.Effect<
          DoctorReport,
          WorktreeOwnershipError | LocalRuntimeError
        > =>
          Effect.gen(function* () {
            // 100% read-only diagnostics: never mutate DB, locks, or files.
            const checks: DoctorCheck[] = [];
            const snapshot = yield* state.readStatusSnapshot(root, "owner");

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

            const pgOpt = yield* state
              .readWorktreePostgres(root)
              .pipe(Effect.result);
            if (pgOpt._tag === "Failure") {
              checks.push({
                id: "postgres-manifest",
                status: "fail",
                message: pgOpt.failure.message,
              });
            } else if (Option.isSome(pgOpt.success)) {
              const pg = pgOpt.success.value;
              checks.push({
                id: "postgres-manifest",
                status: "pass",
                message: `Worktree Postgres schema ${pg.schema} configured on ${pg.container}.`,
              });
              const controlUrl = pg.urls.CONTROL_DB;
              if (controlUrl) {
                const probe = yield* probePostgres(controlUrl);
                checks.push(
                  probe.ok
                    ? {
                        id: "postgres-connectivity",
                        status: "pass",
                        message: `Postgres control schema ${pg.schema} is reachable (SELECT 1).`,
                      }
                    : {
                        id: "postgres-connectivity",
                        status: "warn",
                        message: `Postgres control schema ${pg.schema} is not currently reachable: ${redactDatabaseUrlsInText(probe.message)}`,
                        detail:
                          "Run pnpm infra:ensure to start the shared Docker Postgres container.",
                      },
                );
              }
            } else {
              checks.push({
                id: "postgres-manifest",
                status: "warn",
                message: "Worktree Postgres schemas are not provisioned yet.",
                detail:
                  "Run pnpm infra:ensure to provision schemas and apply migrations.",
              });
            }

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

        return { runDoctor };
      }),
    );

  static readonly Live = this.makeLayer();
}
