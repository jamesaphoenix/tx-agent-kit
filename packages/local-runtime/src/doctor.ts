import { Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { assertLocalEndpoint } from "@tx-agent-kit/runtime";
import { pass, report, warn, fail, type CheckReport } from "./checks.ts";
import { ProjectChoices } from "./choices.ts";
import { LocalDatabase } from "./database.ts";
import type { LocalRuntimeError, WorktreeOwnershipError } from "./errors.ts";
import { LocalSeed, localStateDir, type LocalPersona } from "./seed.ts";
import {
  WorktreeState,
  redactDatabaseUrls,
  worktreeUrls,
  type DevelopmentRuntime,
} from "./state.ts";

/** What `dev status` prints about a checkout, whether it runs or not. */
export interface RuntimeStatusSnapshot {
  readonly root: string;
  readonly worktreeId: string | null;
  readonly postgresSchema: string | null;
  /** Without the passwords. */
  readonly postgresUrls: Readonly<Record<string, string>> | null;
  readonly apiUrl: string | null;
  readonly webUrl: string | null;
  readonly devtoolsMcpUrl: string | null;
  readonly runtime: DevelopmentRuntime | null;
  readonly persona: LocalPersona;
  readonly organization: string | null;
  readonly workspace: string | null;
  readonly seeded: boolean;
  readonly temporal: boolean | null;
}

export interface DoctorReport extends CheckReport {
  readonly snapshot: RuntimeStatusSnapshot;
}

type StatusFailure = WorktreeOwnershipError | LocalRuntimeError;

export interface LocalDoctorService {
  readonly readStatusSnapshot: (
    root: string,
    persona?: LocalPersona,
  ) => Effect.Effect<RuntimeStatusSnapshot, StatusFailure>;
  /** Only reads. A doctor that repaired things would hide what was wrong. */
  readonly runDoctor: (root: string) => Effect.Effect<DoctorReport, StatusFailure>;
}

export class LocalDoctor extends Context.Service<
  LocalDoctor,
  LocalDoctorService
>()("@tx-agent-kit/local-runtime/doctor/LocalDoctor") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const choices = yield* ProjectChoices;
      const seed = yield* LocalSeed;
      const database = yield* LocalDatabase;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const http = yield* HttpClient.HttpClient;

      const readStatusSnapshot = (root: string, persona: LocalPersona = "owner") =>
        Effect.gen(function* () {
          const { temporal } = yield* choices.read(root);
          const worktree = Option.getOrUndefined(
            yield* state.readWorktreeContext(root),
          );
          const runtime = yield* state.readActiveRuntime(root);
          const login = Option.getOrUndefined(
            yield* seed.readPersonaContext(root, persona),
          );
          // checkWorktreeDatabase says what is wrong with a descriptor that cannot be read.
          const databases = Option.getOrUndefined(
            yield* database
              .readWorktreeDatabase(root)
              .pipe(Effect.orElseSucceed(() => Option.none())),
          );
          const urls = worktree && worktreeUrls(worktree.ports);
          return {
            root,
            worktreeId: worktree?.id ?? null,
            postgresSchema: worktree?.schema ?? null,
            postgresUrls: databases ? redactDatabaseUrls(databases.urls) : null,
            apiUrl: urls?.apiUrl ?? null,
            webUrl: urls?.webUrl ?? null,
            devtoolsMcpUrl: urls?.devtoolsMcpUrl ?? null,
            runtime: Option.getOrNull(runtime),
            persona,
            organization: login?.tenantId ?? null,
            workspace: login?.workspaceId ?? null,
            seeded: login?.tenantId !== undefined,
            temporal,
          };
        });

      const answers = (url: string) =>
        http.execute(HttpClientRequest.get(url)).pipe(
          Effect.timeout("1500 millis"),
          Effect.map(({ status }) => status < 500),
          Effect.orElseSucceed(() => false),
        );

      const checkRuntime = (snapshot: RuntimeStatusSnapshot) =>
        Effect.gen(function* () {
          const { runtime, worktreeId, apiUrl, webUrl, devtoolsMcpUrl } = snapshot;
          if (!runtime || !worktreeId || !apiUrl || !devtoolsMcpUrl)
            return [
              warn(
                "dev-runtime",
                "No development runtime is active in this worktree.",
                "Run pnpm dev to start the API, the worker and the web app.",
              ),
            ];
          const apiAnswers = yield* Effect.isSuccess(
            Effect.tryPromise(() => assertLocalEndpoint(apiUrl, worktreeId)),
          );
          return [
            apiAnswers
              ? pass(
                  "dev-runtime",
                  `The development runtime is active (API ${apiUrl}, web ${webUrl}).`,
                )
              : fail(
                  "dev-runtime",
                  `The development runtime is active as process ${runtime.pid}, but ${apiUrl} does not answer for worktree ${worktreeId}.`,
                ),
            (yield* answers(devtoolsMcpUrl))
              ? pass(
                  "devtools-mcp",
                  `The Effect UI DevTools MCP server answers at ${devtoolsMcpUrl}.`,
                )
              : warn(
                  "devtools-mcp",
                  `The DevTools MCP server does not answer at ${devtoolsMcpUrl}. It starts with the web app.`,
                ),
          ];
        });

      const runDoctor = (root: string) =>
        Effect.gen(function* () {
          const snapshot = yield* readStatusSnapshot(root);
          const { worktreeId, apiUrl, webUrl, organization, workspace } = snapshot;
          const hasSecret = yield* fs
            .exists(path.join(localStateDir(root), "dev.env"))
            .pipe(Effect.orElseSucceed(() => false));
          return {
            ...report([
              worktreeId === null
                ? warn(
                    "worktree-context",
                    "This checkout has not been set up yet.",
                    "Run pnpm infra:ensure or pnpm dev.",
                  )
                : pass(
                    "worktree-context",
                    `This checkout is worktree ${worktreeId} (API ${apiUrl}, web ${webUrl}).`,
                  ),
              hasSecret
                ? pass("local-secrets", "The local AUTH_SECRET exists.")
                : warn(
                    "local-secrets",
                    "There is no local AUTH_SECRET yet.",
                    "pnpm dev and pnpm cli dev seed create it.",
                  ),
              ...(yield* database.checkWorktreeDatabase(root)),
              snapshot.seeded
                ? pass(
                    "local-seed",
                    `The local owner exists (organization ${organization}, workspace ${workspace}).`,
                  )
                : warn(
                    "local-seed",
                    "The local owner does not exist yet.",
                    "Run pnpm cli dev seed.",
                  ),
              ...(yield* checkRuntime(snapshot)),
            ]),
            snapshot,
          };
        });

      return { readStatusSnapshot, runDoctor };
    }),
  );
}
