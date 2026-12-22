import {
  operationsById,
  requestTarget,
  type Capability,
  type Operation,
  type RequestFields,
} from "@tx-agent-kit/application";
import {
  LocalSeed,
  WorktreeState,
  type LocalDatabase,
  type LocalInfra,
  type LocalPersona,
  type ProcessSupervisor,
  type ResetLocalOutcome,
} from "@tx-agent-kit/local-runtime";
import type { JsonValue } from "@tx-agent-kit/runtime";
import {
  Context,
  Effect,
  Layer,
  Schema,
  type FileSystem,
  type Path,
} from "effect";
import type { HttpClient } from "effect/http";
import { CliCommandError, type CliFailure } from "./errors";
import { drainLocalJobs } from "./jobs";
import { seedLocalPersonas } from "./local/personas";
import { withLocal } from "./local/session";
import {
  loginProfileWithDeviceFlow,
  loginProfileWithTokenEnv,
} from "./login";
import { deleteCliProfile, readCliProfile } from "./profiles";
import { executeRemoteOperation, fetchRemoteCapabilities } from "./transport";

export interface SeededPersona {
  readonly persona: LocalPersona;
  readonly email: string;
  readonly organization: string;
  readonly workspace: string;
}

export interface CliExecutionService {
  readonly discoverCapabilities: (options: {
    readonly profile?: string | undefined;
    readonly persona: LocalPersona;
    readonly tenantId?: string | undefined;
    readonly workspaceId?: string | undefined;
  }) => Effect.Effect<readonly Capability[], CliFailure>;
  readonly executeOperation: (
    operation: Operation,
    rawInput: RequestFields,
    options: {
      readonly profile?: string | undefined;
      readonly persona: LocalPersona;
      readonly yes: boolean;
      readonly dryRun: boolean;
    },
  ) => Effect.Effect<JsonValue, CliFailure>;
  readonly seedPersonas: (
    root: string,
    personas: readonly LocalPersona[],
  ) => Effect.Effect<readonly SeededPersona[], CliFailure>;
  readonly resetLocal: (
    root: string,
    confirmed: boolean,
  ) => Effect.Effect<ResetLocalOutcome, CliFailure>;
  readonly setContext: (
    root: string,
    options: {
      readonly persona: LocalPersona;
      readonly tenantId?: string | undefined;
      readonly workspaceId?: string | undefined;
    },
  ) => Effect.Effect<
    { readonly organization: string; readonly workspace: string },
    CliFailure
  >;
  readonly drainJobs: (
    root: string,
    options: {
      readonly profile?: string | undefined;
      readonly persona: LocalPersona;
      readonly tenantId?: string | undefined;
      readonly yes: boolean;
      readonly dryRun: boolean;
    },
  ) => Effect.Effect<JsonValue, CliFailure>;
  readonly loginProfile: (options: {
    readonly profile: string;
    readonly url: string;
    readonly tokenEnv?: string | undefined;
  }) => Effect.Effect<
    { readonly profile: string; readonly authenticated: true },
    CliFailure
  >;
  readonly logoutProfile: (
    profile: string,
  ) => Effect.Effect<
    { readonly profile: string; readonly loggedOut: true },
    CliFailure
  >;
}

const decodeJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

/** A local operation result as the JSON the CLI prints, read back through its JSON text. */
const toJsonOutput = <A>(operationId: string, result: A): Effect.Effect<JsonValue, CliCommandError> =>
  decodeJsonText(JSON.stringify(result)).pipe(
    Effect.mapError(
      () =>
        new CliCommandError({
          code: "INVALID_OUTPUT",
          message: `Operation ${operationId} returned a result that is not JSON.`,
        }),
    ),
  );

const presentFields = (fields: RequestFields): Schema.JsonObject =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value] as const],
    ),
  );

export class CliExecution extends Context.Service<
  CliExecution,
  CliExecutionService
>()("@tx-agent-kit/cli/execution/CliExecution") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const seed = yield* LocalSeed;
      const services = yield* Effect.context<
        | WorktreeState
        | LocalInfra
        | LocalDatabase
        | LocalSeed
        | ProcessSupervisor
        | FileSystem.FileSystem
        | Path.Path
        | HttpClient.HttpClient
      >();

      const discoverCapabilities: CliExecutionService["discoverCapabilities"] =
        (options) =>
          Effect.gen(function* () {
            if (options.profile !== undefined) {
              const profile = yield* readCliProfile(options.profile).pipe(
                Effect.provide(services),
              );
              return yield* fetchRemoteCapabilities(profile, {
                tenantId: options.tenantId,
                workspaceId: options.workspaceId,
              }).pipe(Effect.provide(services));
            }
            const root = yield* state.repositoryRoot();
            return yield* withLocal(root, options.persona, (local) =>
              local
                .execute("getCapabilities", {
                  tenantId: options.tenantId ?? local.login.tenantId,
                  workspaceId: options.workspaceId ?? local.login.workspaceId,
                })
                .pipe(
                  Effect.map((items) =>
                    items.filter((item) => item.surfaces.includes("cli")),
                  ),
                ),
            ).pipe(Effect.provide(services));
          });

      const executeOperation: CliExecutionService["executeOperation"] = (
        operation,
        rawInput,
        options,
      ) =>
        Effect.gen(function* () {
          // Local credits and payments are test data, so only a remote profile can cost money.
          const { destructive, billable } = operation.effects;
          const costsMoney = billable && options.profile !== undefined;
          if ((destructive || costsMoney) && !options.yes) {
            return yield* new CliCommandError({
              code: "CONFIRMATION_REQUIRED",
              message: destructive
                ? "This cannot be undone. Use --yes to confirm."
                : "This can cost money. Use --yes to confirm.",
            });
          }
          if (options.profile !== undefined) {
            const profile = yield* readCliProfile(options.profile).pipe(
              Effect.provide(services),
            );
            if (options.dryRun) {
              const target = yield* Effect.fromResult(
                requestTarget(profile.url, operation, rawInput),
              ).pipe(
                Effect.mapError(
                  ({ message }) => new CliCommandError({ code: "INVALID_PARAMETER", message }),
                ),
              );
              return {
                mode: "remote",
                operation: operation.id,
                input: presentFields(rawInput),
                url: target.url.href,
              };
            }
            return yield* executeRemoteOperation(
              profile.url,
              profile.token,
              operation,
              rawInput,
            ).pipe(Effect.provide(services));
          }

          const root = yield* state.repositoryRoot();
          return yield* withLocal(root, options.persona, (local) =>
            Effect.gen(function* () {
              const payload: Record<string, JsonValue | undefined> = {
                ...rawInput,
              };
              const fields = operation.input.fields;
              if ("tenantId" in fields && payload.tenantId === undefined) {
                payload.tenantId = local.login.tenantId;
              }
              if (
                "workspaceId" in fields &&
                payload.workspaceId === undefined
              ) {
                payload.workspaceId = local.login.workspaceId;
              }
              if (options.dryRun) {
                const preview: JsonValue = {
                  mode: "local",
                  operation: operation.id,
                  input: presentFields(payload),
                };
                return preview;
              }
              const result = yield* local.execute(operation.id, payload);
              return yield* toJsonOutput(operation.id, result);
            }),
          ).pipe(Effect.provide(services));
        });

      const seedPersonas: CliExecutionService["seedPersonas"] = (
        root,
        personas,
      ) => seedLocalPersonas(root, personas).pipe(Effect.provide(services));

      const setContext: CliExecutionService["setContext"] = (root, options) =>
        withLocal(root, options.persona, ({ execute, login }) =>
          Effect.gen(function* () {
            const { tenantId = login.tenantId } = options;
            // A new organization starts at its first workspace.
            const workspaceId =
              options.workspaceId ??
              (tenantId === login.tenantId
                ? login.workspaceId
                : (yield* execute("listWorkspaces", { tenantId }))[0]?.id);
            // Fails unless this persona may use the workspace.
            const { id } = yield* execute("getWorkspace", { tenantId, id: workspaceId });
            yield* seed.writePersonaContext(root, options.persona, {
              ...login,
              tenantId,
              workspaceId: id,
            });
            return { organization: tenantId, workspace: id };
          }),
        ).pipe(Effect.provide(services));

      const drainJobs: CliExecutionService["drainJobs"] = (root, options) =>
        options.profile !== undefined || options.dryRun
          ? executeOperation(
              operationsById.drainJobs,
              { tenantId: options.tenantId },
              options,
            )
          : withLocal(root, options.persona, ({ execute, login, env }) => {
              const { tenantId = login.tenantId } = options;
              return env
                ? drainLocalJobs({ execute, env, tenantId })
                : execute("drainJobs", { tenantId });
            }).pipe(Effect.provide(services));

      const loginProfile: CliExecutionService["loginProfile"] = (options) =>
        options.tokenEnv !== undefined
          ? loginProfileWithTokenEnv(
              options.profile,
              options.url,
              options.tokenEnv,
            ).pipe(Effect.provide(services))
          : loginProfileWithDeviceFlow(options.profile, options.url).pipe(
              Effect.provide(services),
            );

      const logoutProfile: CliExecutionService["logoutProfile"] = (profile) =>
        deleteCliProfile(profile).pipe(
          Effect.provide(services),
          Effect.as({ profile, loggedOut: true as const }),
        );

      return {
        discoverCapabilities,
        executeOperation,
        seedPersonas,
        resetLocal: seed.resetLocalState,
        setContext,
        drainJobs,
        loginProfile,
        logoutProfile,
      };
    }),
  );
}
