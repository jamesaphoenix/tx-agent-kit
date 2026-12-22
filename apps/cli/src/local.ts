import { randomBytes } from "node:crypto";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  createApplication,
  operationsById,
  type Actor,
  type Operation,
  type OperationById,
  type OperationId,
} from "@tx-agent-kit/application";
import {
  LOCAL_PERSONAS,
  LocalInfra,
  LocalRuntimeError,
  LocalSeed,
  ProcessSupervisor,
  WorktreeState,
  causeMessage,
  isLocalPersona,
  localStateDir,
  resolveShutdownTimeoutMs,
  type DevelopmentRuntime,
  type LocalPersona,
  type LocalRuntimeFailure,
  type ResetLocalOutcome,
  type SeedPersonaOutcome,
} from "@tx-agent-kit/local-runtime";
import {
  assertLocalEndpoint,
  failure,
  openNodeAppEnv,
  type AppEnv,
  type DomainError,
  type JsonValue,
} from "@tx-agent-kit/runtime";
import { RemoteTransportError } from "./errors";
import { JsonInputRecordSchema, executeInternalRemoteOperation } from "./transport";

/** Operation input as the CLI builds it: JSON fields, absent ones left undefined. */
type LocalOperationInput = Readonly<Record<string, JsonValue | undefined>>;

/** What a CLI session runs operations through: the local application, or the worktree API. */
export interface LocalApp {
  readonly execute: <Id extends OperationId>(
    id: Id,
    input: LocalOperationInput,
    actor?: Actor,
  ) => Effect.Effect<OperationById[Id]["output"]["Type"], DomainError>;
}

export interface LocalSession {
  readonly app: LocalApp;
  readonly env: AppEnv | undefined;
  readonly actor: Actor;
  readonly context: {
    email: string;
    password: string;
    tenantId?: string | undefined;
    workspaceId?: string | undefined;
  };
  readonly save: () => Effect.Effect<void, LocalRuntimeError>;
  readonly disposeRuntime?: () => Effect.Effect<void, never>;
}

/** The catch handler for a rejected promise: a LocalRuntimeError carrying whatever was thrown. */
export const localFailure =
  (code: string, prefix = "") =>
  <C>(cause: C): LocalRuntimeError =>
    new LocalRuntimeError({
      code,
      message: `${prefix}${causeMessage(typeof cause === "object" ? cause : String(cause))}`,
    });

let disposeTimedOut = false;

export const consumeDisposeTimedOut = (): boolean => {
  const timedOut = disposeTimedOut;
  disposeTimedOut = false;
  return timedOut;
};

export const disposeWithTimeout = (
  dispose: () => Promise<void>,
  timeoutMs: number = resolveShutdownTimeoutMs(),
): Effect.Effect<void, never> =>
  Effect.callback<void, never>((resume) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      disposeTimedOut = true;
      resume(Effect.void);
    }, timeoutMs);
    timer.unref?.();
    void Promise.resolve()
      .then(dispose)
      .then(
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resume(Effect.void);
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resume(Effect.void);
        },
      );
    return Effect.sync(() => {
      settled = true;
      clearTimeout(timer);
    });
  });

const SignInResponseSchema = Schema.Struct({
  token: Schema.optional(Schema.String),
  user: Schema.optional(Schema.Struct({ id: Schema.String })),
  message: Schema.optional(Schema.String),
});

const tryAuth = <A>(
  label: string,
  fn: () => Promise<A>,
): Effect.Effect<A, LocalRuntimeError> =>
  Effect.tryPromise({
    try: fn,
    catch: localFailure("LOCAL_AUTH_FAILED", `${label}: `),
  });

interface Identified {
  readonly id: string;
}

/** The organization operations seeding calls, naming only the fields it reads. */
interface SeedOrganizations {
  readonly list: (actor: Actor) => Effect.Effect<readonly Identified[], DomainError>;
  readonly create: (actor: Actor) => Effect.Effect<Identified, DomainError>;
  readonly listWorkspaces: (
    tenantId: string,
    actor: Actor,
  ) => Effect.Effect<readonly Identified[], DomainError>;
  readonly createWorkspace: (
    tenantId: string,
    actor: Actor,
  ) => Effect.Effect<Identified, DomainError>;
  readonly listMembers: (
    tenantId: string,
    actor: Actor,
  ) => Effect.Effect<readonly { readonly userId: string }[], DomainError>;
}

export interface SeedApplication {
  readonly auth: {
    readonly api: {
      readonly signInEmail: (input: {
        readonly body: { readonly email: string; readonly password: string };
      }) => Promise<{
        readonly token: string | null;
        readonly user: { readonly id: string };
      }>;
      readonly signUpEmail: (input: {
        readonly body: {
          readonly name: string;
          readonly email: string;
          readonly password: string;
        };
      }) => Promise<{
        readonly token: string | null;
        readonly user: { readonly id: string };
      }>;
      readonly addMember: (input: {
        readonly body: {
          readonly organizationId: string;
          readonly userId: string;
          readonly role: "admin" | "member";
        };
      }) => Promise<object>;
      readonly addTeamMember: (input: {
        readonly headers: Headers;
        readonly body: {
          readonly teamId: string;
          readonly userId: string;
          readonly organizationId?: string | undefined;
        };
      }) => Promise<object>;
    };
  };
  readonly organizations: SeedOrganizations;
  readonly seedLocalCredits: ReturnType<
    typeof createApplication
  >["seedLocalCredits"];
}

const seedApplication = (
  app: ReturnType<typeof createApplication>,
): SeedApplication => ({
  auth: app.auth,
  seedLocalCredits: app.seedLocalCredits,
  organizations: {
    list: (actor) => app.execute("listOrganizations", {}, actor),
    create: (actor) =>
      app.execute(
        "createOrganization",
        { name: "Development organization", slug: "development" },
        actor,
      ),
    listWorkspaces: (tenantId, actor) =>
      app.execute("listWorkspaces", { tenantId }, actor),
    createWorkspace: (tenantId, actor) =>
      app.execute(
        "createWorkspace",
        { tenantId, name: "Development workspace" },
        actor,
      ),
    listMembers: (tenantId, actor) =>
      app.execute("listMembers", { tenantId }, actor),
  },
});

const ensurePersonaSetup = (
  app: SeedApplication,
  persona: LocalPersona,
  root: string,
  state: WorktreeState["Service"],
): Effect.Effect<
  {
    readonly actor: Actor;
    readonly context: {
      email: string;
      password: string;
      tenantId?: string | undefined;
      workspaceId?: string | undefined;
    };
    readonly save: () => Effect.Effect<void, LocalRuntimeError>;
  },
  LocalRuntimeError | DomainError
> =>
  Effect.gen(function* () {
    const existingOpt = yield* state.readPersonaContext(root, persona);
    const mutableContext: {
      email: string;
      password: string;
      tenantId?: string | undefined;
      workspaceId?: string | undefined;
    } = Option.isSome(existingOpt)
      ? { ...existingOpt.value }
      : {
          email: `${persona}@local.example.test`,
          password: randomBytes(24).toString("hex"),
        };

    const save = (): Effect.Effect<void, LocalRuntimeError> =>
      state.writePersonaContext(root, persona, {
        email: mutableContext.email,
        password: mutableContext.password,
        ...(mutableContext.tenantId !== undefined
          ? { tenantId: mutableContext.tenantId }
          : {}),
        ...(mutableContext.workspaceId !== undefined
          ? { workspaceId: mutableContext.workspaceId }
          : {}),
      });

    if (Option.isNone(existingOpt)) {
      yield* save();
    }

    const signInAttempt = yield* tryAuth("signInEmail", () =>
      app.auth.api.signInEmail({
        body: {
          email: mutableContext.email,
          password: mutableContext.password,
        },
      }),
    ).pipe(Effect.result);

    const login =
      signInAttempt._tag === "Success"
        ? signInAttempt.success
        : yield* tryAuth("signUpEmail", () =>
            app.auth.api.signUpEmail({
              body: {
                name: `Local ${persona}`,
                email: mutableContext.email,
                password: mutableContext.password,
              },
            }),
          );

    if (!login.token) {
      return yield* new LocalRuntimeError({
        code: "SESSION_FAILED",
        message: "Local session was not created.",
      });
    }

    const actor: Actor = {
      userId: login.user.id,
      headers: new Headers({ authorization: `Bearer ${login.token}` }),
    };

    if (persona === "owner") {
      const orgs = yield* app.organizations.list(actor);
      if (
        !mutableContext.tenantId ||
        !orgs.some((o) => o.id === mutableContext.tenantId)
      ) {
        const org = yield* app.organizations.create(actor);
        mutableContext.tenantId = org.id;
      }
      const teams = yield* app.organizations.listWorkspaces(
        mutableContext.tenantId,
        actor,
      );
      mutableContext.workspaceId = teams.some(
        (t) => t.id === mutableContext.workspaceId,
      )
        ? mutableContext.workspaceId
        : teams[0]?.id;
      if (!mutableContext.workspaceId) {
        const row = yield* app.organizations.createWorkspace(
          mutableContext.tenantId,
          actor,
        );
        mutableContext.workspaceId = row.id;
      }
      // Fixture-only application operation, never an API endpoint or remote command.
      yield* app.seedLocalCredits(mutableContext.tenantId, actor);
    } else {
      const ownerOpt = yield* state.readPersonaContext(root, "owner");
      const tenantId = Option.getOrUndefined(ownerOpt)?.tenantId;
      if (Option.isNone(ownerOpt) || !tenantId) {
        return yield* new LocalRuntimeError({
          code: "OWNER_NOT_SEEDED",
          message: "Owner persona must be seeded before admin or member.",
        });
      }
      const owner = ownerOpt.value;
      const ownerLogin = yield* tryAuth("ownerSignInEmail", () =>
        app.auth.api.signInEmail({
          body: { email: owner.email, password: owner.password },
        }),
      );
      const headers = new Headers({
        authorization: `Bearer ${ownerLogin.token}`,
      });
      mutableContext.tenantId = tenantId;
      mutableContext.workspaceId = owner.workspaceId;
      const members = yield* app.organizations.listMembers(tenantId, {
        userId: ownerLogin.user.id,
        headers,
      });
      if (!members.some((m) => m.userId === login.user.id)) {
        yield* tryAuth("addMember", () =>
          app.auth.api.addMember({
            body: {
              organizationId: tenantId,
              userId: login.user.id,
              role: persona === "admin" ? "admin" : "member",
            },
          }),
        );
      }
      const workspaceId = mutableContext.workspaceId;
      if (workspaceId) {
        const teamAttempt = yield* tryAuth("addTeamMember", () =>
          app.auth.api.addTeamMember({
            headers,
            body: {
              teamId: workspaceId,
              userId: login.user.id,
              organizationId: mutableContext.tenantId,
            },
          }),
        ).pipe(Effect.result);
        if (
          teamAttempt._tag === "Failure" &&
          !teamAttempt.failure.message.includes("already")
        ) {
          return yield* teamAttempt.failure;
        }
      }
    }

    yield* save();
    return { actor, context: mutableContext, save };
  });

export const withLocal = <A, E, R>(
  root: string,
  personaInput: string,
  action: (local: LocalSession) => Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  E | LocalRuntimeFailure | RemoteTransportError | DomainError,
  | R
  | WorktreeState
  | LocalInfra
  | LocalSeed
  | ProcessSupervisor
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const state = yield* WorktreeState;
    const infra = yield* LocalInfra;
    const seed = yield* LocalSeed;
    const processes = yield* ProcessSupervisor;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const http = yield* HttpClient.HttpClient;

    yield* state.assertWorktreeAvailable(root);
    if (!isLocalPersona(personaInput)) {
      return yield* new LocalRuntimeError({
        code: "INVALID_PERSONA",
        message: "Expected owner, admin or member persona.",
      });
    }
    const persona: LocalPersona = personaInput;

    // Attach to an already-running pnpm dev runtime when active.
    const activeOpt = yield* state.readActiveRuntime(root);
    if (Option.isSome(activeOpt)) {
      const active = activeOpt.value;
      const apiBase = active.apiUrl ?? active.api;
      const webOrigin = active.webUrl ?? active.web;
      const identityOpt = yield* state.readWorktreeContext(root);
      if (Option.isNone(identityOpt)) {
        return yield* new LocalRuntimeError({
          code: "MISSING_WORKTREE_IDENTITY",
          message:
            "Missing worktree identity; restart setup before attaching the CLI",
        });
      }
      yield* Effect.tryPromise({
        try: () => assertLocalEndpoint(apiBase, identityOpt.value.id),
        catch: localFailure("LOCAL_ENDPOINT_MISMATCH"),
      });

      const contextOpt = yield* state.readPersonaContext(root, persona);
      if (Option.isNone(contextOpt)) {
        return yield* new LocalRuntimeError({
          code: "PERSONA_NOT_SEEDED",
          message: `Local ${persona} persona has not been seeded yet. Run pnpm cli dev seed.`,
        });
      }
      const mutableContext: {
        email: string;
        password: string;
        tenantId?: string | undefined;
        workspaceId?: string | undefined;
      } = { ...contextOpt.value };

      const signInRes = yield* http
        .execute(
          HttpClientRequest.bodyJsonUnsafe(
            HttpClientRequest.post(`${apiBase}/api/auth/sign-in/email`).pipe(
              HttpClientRequest.setHeader("origin", webOrigin),
            ),
            {
              email: mutableContext.email,
              password: mutableContext.password,
            },
          ),
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new LocalRuntimeError({
                code: "ATTACH_LOGIN_FAILED",
                message: `Unable to reach local auth endpoint: ${error.message}`,
              }),
          ),
        );
      const signInText = yield* signInRes.text.pipe(
        Effect.mapError(
          (error) =>
            new LocalRuntimeError({
              code: "ATTACH_LOGIN_FAILED",
              message: `Unable to read login response: ${error.message}`,
            }),
        ),
      );
      const login = yield* Schema.decodeEffect(
        Schema.fromJsonString(SignInResponseSchema),
      )(signInText).pipe(
        Effect.mapError(
          (error) =>
            new LocalRuntimeError({
              code: "ATTACH_LOGIN_FAILED",
              message: `Invalid login response: ${error.message}`,
            }),
        ),
      );

      if (
        signInRes.status < 200 ||
        signInRes.status >= 300 ||
        !login.token ||
        !login.user
      ) {
        return yield* new LocalRuntimeError({
          code: "ATTACH_LOGIN_FAILED",
          message:
            login.message ?? "Unable to attach to the worktree runtime.",
        });
      }
      const token = login.token;
      const actor: Actor = {
        userId: login.user.id,
        headers: new Headers({ authorization: `Bearer ${token}` }),
      };

      const decodeOutput = <S extends Schema.Top & { readonly DecodingServices: never }>(
        output: S,
        result: JsonValue,
      ): Effect.Effect<S["Type"], DomainError> =>
        Schema.decodeUnknownEffect(output)(result).pipe(
          Effect.mapError(() => failure("unavailable", "Invalid API result")),
        );

      const execute = <Id extends OperationId>(
        id: Id,
        input: LocalOperationInput,
      ): Effect.Effect<OperationById[Id]["output"]["Type"], DomainError> =>
        Effect.gen(function* () {
          const op: Operation = operationsById[id];
          const validated = yield* Schema.decodeUnknownEffect(op.input)(input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(JsonInputRecordSchema)),
            Effect.mapError(() => failure("invalid", "Invalid command input")),
          );
          const result = yield* executeInternalRemoteOperation(
            apiBase,
            token,
            op,
            validated,
          ).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            Effect.mapError((error) => failure("unavailable", error.message)),
          );
          return yield* decodeOutput(operationsById[id].output, result);
        });

      const save = (): Effect.Effect<void, LocalRuntimeError> =>
        state.writePersonaContext(root, persona, {
          email: mutableContext.email,
          password: mutableContext.password,
          ...(mutableContext.tenantId !== undefined
            ? { tenantId: mutableContext.tenantId }
            : {}),
          ...(mutableContext.workspaceId !== undefined
            ? { workspaceId: mutableContext.workspaceId }
            : {}),
        });

      return yield* action({
        app: { execute },
        env: undefined,
        actor,
        context: mutableContext,
        save,
      });
    }

    // Direct local execution against worktree Postgres inside a bounded Effect Scope (zero HTTP hop).
    const stateDir = localStateDir(root);
    yield* fs.makeDirectory(stateDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "FS_MKDIR_FAILED",
            message: `Failed to create ${stateDir}: ${error.message}`,
          }),
      ),
    );

    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* processes.acquireDirectoryLock(path.join(root, "state"), {
          staleMs: 10_000,
          timeoutMs: 60_000,
          retryDelayMs: 250,
          unlockOnProcessExit: true,
        });
        yield* state.assertWorktreeAvailable(root);
        const context = yield* infra.ensureWorktreeContext(root);
        const secrets = yield* seed.ensureLocalSecrets(root);
        yield* processes.runCommand("pnpm", ["db:migrate:local"], {
          cwd: root,
          stderrOnly: true,
        });
        // Migrating (re)starts Postgres, which can change its port, so read the URLs afterwards.
        const urls = yield* infra.configureLocalPostgresEnv(root);

        let runtimeRef: ReturnType<typeof openNodeAppEnv> | undefined;

        const disposeRuntime = Effect.gen(function* () {
          const current = runtimeRef;
          runtimeRef = undefined;
          if (current) {
            yield* disposeWithTimeout(
              () => current.dispose(),
              resolveShutdownTimeoutMs(),
            );
          }
        });

        const opened = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const nodeEnv = openNodeAppEnv({
              urls,
              overrides: {
                AUTH_SECRET: secrets.authSecret,
                APP_URL: `http://localhost:${context.ports.web}`,
                DEFAULT_SHARD: "shard-0",
                ENVIRONMENT: "local",
                WORKTREE_ID: context.id,
                ENABLED_MODULES: process.env.LOCAL_MODULES ?? "",
                SYSTEM_ADMIN_EMAILS: process.env.LOCAL_SYSTEM_ADMIN_EMAILS ?? "",
                ...(process.env.NATIVE_BRIDGE_SECRET !== undefined
                  ? { NATIVE_BRIDGE_SECRET: process.env.NATIVE_BRIDGE_SECRET }
                  : {}),
              },
            });
            runtimeRef = nodeEnv;
            return nodeEnv;
          }),
          () => disposeRuntime,
        );

        const app = createApplication(opened.env);
        const setup = yield* ensurePersonaSetup(
          seedApplication(app),
          persona,
          root,
          state,
        );

        return yield* action({
          app,
          env: opened.env,
          actor: setup.actor,
          context: setup.context,
          save: setup.save,
          disposeRuntime: () => disposeRuntime,
        });
      }),
    );
  });

export const orderSeedPersonas = (
  personas: readonly LocalPersona[],
): readonly LocalPersona[] => {
  const unique = Array.from(new Set(personas));
  return [
    "owner",
    ...unique.filter((persona) => persona !== "owner"),
  ];
};

export interface SeedLocalPersonasOptions {
  readonly openEnv?: typeof openNodeAppEnv | undefined;
  readonly createApp?: ((env: AppEnv) => SeedApplication) | undefined;
}

export const seedLocalPersonas = (
  root: string,
  personas: readonly LocalPersona[] = LOCAL_PERSONAS,
  options?: SeedLocalPersonasOptions,
): Effect.Effect<
  readonly SeedPersonaOutcome[],
  LocalRuntimeFailure | RemoteTransportError | DomainError,
  | WorktreeState
  | LocalInfra
  | LocalSeed
  | ProcessSupervisor
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const state = yield* WorktreeState;
    const infra = yield* LocalInfra;
    const seed = yield* LocalSeed;
    const processes = yield* ProcessSupervisor;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    yield* state.assertWorktreeAvailable(root);
    const ordered = orderSeedPersonas(personas);

    const stateDir = localStateDir(root);
    yield* fs.makeDirectory(stateDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.mapError(
        (error) =>
          new LocalRuntimeError({
            code: "FS_MKDIR_FAILED",
            message: `Failed to create ${stateDir}: ${error.message}`,
          }),
      ),
    );

    const openEnvFn = options?.openEnv ?? openNodeAppEnv;
    const createAppFn =
      options?.createApp ??
      ((env: AppEnv) => seedApplication(createApplication(env)));
    const activeOpt = yield* state.readActiveRuntime(root);

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const acquireActiveSeedLock = (active: DevelopmentRuntime) =>
          Effect.gen(function* () {
            const apiBase = active.apiUrl ?? active.api;
            const identityOpt = yield* state.readWorktreeContext(root);
            if (Option.isNone(identityOpt)) {
              return yield* new LocalRuntimeError({
                code: "MISSING_WORKTREE_IDENTITY",
                message:
                  "Missing worktree identity; restart setup before seeding personas",
              });
            }
            yield* Effect.tryPromise({
              try: () => assertLocalEndpoint(apiBase, identityOpt.value.id),
              catch: localFailure("LOCAL_ENDPOINT_MISMATCH"),
            });
            // Serialize concurrent `dev seed` invocations without deadlocking against `pnpm dev`'s `state` lock.
            yield* processes.acquireDirectoryLock(path.join(root, "state/seed"), {
              staleMs: 10_000,
              timeoutMs: 60_000,
              retryDelayMs: 250,
              unlockOnProcessExit: true,
            });
          });

        let runtimeActive = Option.isSome(activeOpt);
        if (Option.isSome(activeOpt)) {
          yield* acquireActiveSeedLock(activeOpt.value);
        } else {
          yield* processes
            .acquireDirectoryLock(path.join(root, "state"), {
              staleMs: 10_000,
              timeoutMs: 60_000,
              retryDelayMs: 250,
              unlockOnProcessExit: true,
            })
            .pipe(
              Effect.catchTag("LockError", (lockError) =>
                Effect.gen(function* () {
                  if (lockError.code !== "ELOCKED") {
                    return yield* lockError;
                  }
                  const rechecked = yield* state.readActiveRuntime(root);
                  if (Option.isSome(rechecked)) {
                    runtimeActive = true;
                    yield* acquireActiveSeedLock(rechecked.value);
                    return;
                  }
                  return yield* lockError;
                }),
              ),
            );
        }

        yield* state.assertWorktreeAvailable(root);
        const context = yield* infra.ensureWorktreeContext(root);
        const secrets = yield* seed.ensureLocalSecrets(root);
        if (!runtimeActive) {
          yield* processes.runCommand("pnpm", ["db:migrate:local"], {
            cwd: root,
            stderrOnly: true,
          });
        }
        // Migrating (re)starts Postgres, which can change its port, so read the URLs afterwards.
        const urls = yield* infra.configureLocalPostgresEnv(root);

        const opened = yield* Effect.acquireRelease(
          Effect.sync(() =>
            openEnvFn({
              urls,
              overrides: {
                AUTH_SECRET: secrets.authSecret,
                APP_URL: `http://localhost:${context.ports.web}`,
                DEFAULT_SHARD: "shard-0",
                ENVIRONMENT: "local",
                WORKTREE_ID: context.id,
                ENABLED_MODULES: process.env.LOCAL_MODULES ?? "",
                SYSTEM_ADMIN_EMAILS: process.env.LOCAL_SYSTEM_ADMIN_EMAILS ?? "",
                ...(process.env.NATIVE_BRIDGE_SECRET !== undefined
                  ? { NATIVE_BRIDGE_SECRET: process.env.NATIVE_BRIDGE_SECRET }
                  : {}),
              },
            }),
          ),
          (nodeEnv) =>
            disposeWithTimeout(
              () => nodeEnv.dispose(),
              resolveShutdownTimeoutMs(),
            ),
        );

        const app = createAppFn(opened.env);
        const results = yield* seed.runSeedPersonas(root, ordered, (persona) =>
          ensurePersonaSetup(app, persona, root, state).pipe(
            Effect.map((setup) => ({
              persona,
              email: setup.context.email,
              organization: setup.context.tenantId ?? null,
              workspace: setup.context.workspaceId ?? null,
            })),
          ),
        );
        return results.filter((entry) => personas.includes(entry.persona));
      }),
    );
  });

export const resetLocal = (
  root: string,
  confirmed: boolean,
): Effect.Effect<ResetLocalOutcome, LocalRuntimeFailure, LocalSeed> =>
  Effect.gen(function* () {
    const seed = yield* LocalSeed;
    return yield* seed.resetLocalState(root, confirmed);
  });
