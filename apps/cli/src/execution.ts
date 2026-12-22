import {
  requestTarget,
  type Capability,
  type Operation,
  type RequestFields,
} from "@tx-agent-kit/application";
import {
  LocalInfra,
  LocalSeed,
  ProcessSupervisor,
  WorktreeState,
  type LocalPersona,
  type ResetLocalOutcome,
  type SeedPersonaOutcome,
} from "@tx-agent-kit/local-runtime";
import type { JsonValue } from "@tx-agent-kit/runtime";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { HttpClient } from "effect/http";
import { findCliOperationById } from "./catalog";
import { CliCommandError, type CliFailure } from "./errors";
import { drainLocalJobs } from "./jobs";
import { resetLocal, seedLocalPersonas, withLocal } from "./local";
import {
  loginProfileWithDeviceFlow,
  loginProfileWithTokenEnv,
} from "./login";
import { deleteCliProfile, readCliProfile } from "./profiles";
import { executeRemoteOperation, fetchRemoteCapabilities } from "./transport";

export interface CliExecutionService {
  readonly discoverCapabilities: (options: {
    readonly profile?: string | undefined;
    readonly persona: string;
    readonly tenantId?: string | undefined;
    readonly workspaceId?: string | undefined;
  }) => Effect.Effect<readonly Capability[], CliFailure>;
  readonly executeOperation: (
    operation: Operation,
    rawInput: RequestFields,
    options: {
      readonly profile?: string | undefined;
      readonly persona: string;
      readonly yes: boolean;
      readonly dryRun: boolean;
    },
  ) => Effect.Effect<JsonValue, CliFailure>;
  readonly seedPersonas: (
    root: string,
    personas: readonly LocalPersona[],
  ) => Effect.Effect<readonly SeedPersonaOutcome[], CliFailure>;
  readonly resetLocal: (
    root: string,
    confirmed: boolean,
  ) => Effect.Effect<ResetLocalOutcome, CliFailure>;
  readonly setContext: (
    root: string,
    options: {
      readonly persona: string;
      readonly tenantId?: string | undefined;
      readonly workspaceId?: string | undefined;
    },
  ) => Effect.Effect<
    {
      readonly organization: string | null;
      readonly workspace: string | null;
    },
    CliFailure
  >;
  readonly drainJobs: (
    root: string,
    options: {
      readonly profile?: string | undefined;
      readonly persona: string;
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

const REMOTE_CONFIRM_OPERATION_IDS = new Set([
  "checkout",
  "portal",
  "topup",
  "transferOwnership",
]);

export class CliExecution extends Context.Service<
  CliExecution,
  CliExecutionService
>()("@tx-agent-kit/cli/execution/CliExecution") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const infra = yield* LocalInfra;
      const seed = yield* LocalSeed;
      const processes = yield* ProcessSupervisor;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const http = yield* HttpClient.HttpClient;

      const runtimeServices = Context.empty().pipe(
        Context.add(WorktreeState, state),
        Context.add(LocalInfra, infra),
        Context.add(LocalSeed, seed),
        Context.add(ProcessSupervisor, processes),
        Context.add(FileSystem.FileSystem, fs),
        Context.add(Path.Path, path),
        Context.add(HttpClient.HttpClient, http),
      );

      const ensureOwnerBeforePersona = (
        root: string,
        persona: string,
      ): Effect.Effect<void, CliFailure> =>
        persona !== "owner"
          ? withLocal(root, "owner", () => Effect.void).pipe(
              Effect.provide(runtimeServices),
            )
          : Effect.void;

      const discoverCapabilities: CliExecutionService["discoverCapabilities"] =
        (options) =>
          Effect.gen(function* () {
            if (options.profile !== undefined) {
              const profile = yield* readCliProfile(options.profile).pipe(
                Effect.provide(runtimeServices),
              );
              return yield* fetchRemoteCapabilities(profile, {
                tenantId: options.tenantId,
                workspaceId: options.workspaceId,
              }).pipe(Effect.provide(runtimeServices));
            }
            const root = yield* state.repositoryRoot();
            yield* ensureOwnerBeforePersona(root, options.persona);
            return yield* withLocal(root, options.persona, (local) =>
              local.app
                .execute(
                  "getCapabilities",
                  {
                    tenantId: options.tenantId ?? local.context.tenantId,
                    workspaceId:
                      options.workspaceId ?? local.context.workspaceId,
                  },
                  local.actor,
                )
                .pipe(
                  Effect.map((items) =>
                    items.filter((item) => item.surfaces.includes("cli")),
                  ),
                ),
            ).pipe(Effect.provide(runtimeServices));
          });

      const executeOperation: CliExecutionService["executeOperation"] = (
        operation,
        rawInput,
        options,
      ) =>
        Effect.gen(function* () {
          if (options.profile !== undefined) {
            const profile = yield* readCliProfile(options.profile).pipe(
              Effect.provide(runtimeServices),
            );
            if (
              (operation.method === "DELETE" ||
                REMOTE_CONFIRM_OPERATION_IDS.has(operation.id)) &&
              !options.yes
            ) {
              return yield* new CliCommandError({
                  code: "CONFIRMATION_REQUIRED",
                  message: "This remote action requires --yes.",
                });
            }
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
            ).pipe(Effect.provide(runtimeServices));
          }

          if (operation.method === "DELETE" && !options.yes) {
            return yield* new CliCommandError({
                code: "CONFIRMATION_REQUIRED",
                message: "Use --yes to confirm deletion.",
              });
          }

          const root = yield* state.repositoryRoot();
          yield* ensureOwnerBeforePersona(root, options.persona);
          return yield* withLocal(root, options.persona, (local) =>
            Effect.gen(function* () {
              const payload: Record<string, JsonValue | undefined> = {
                ...rawInput,
              };
              const fields = operation.input.fields;
              if ("tenantId" in fields && payload.tenantId === undefined) {
                payload.tenantId = local.context.tenantId;
              }
              if (
                "workspaceId" in fields &&
                payload.workspaceId === undefined
              ) {
                payload.workspaceId = local.context.workspaceId;
              }
              if (options.dryRun) {
                const preview: JsonValue = {
                  mode: "local",
                  operation: operation.id,
                  input: presentFields(payload),
                };
                return preview;
              }
              const result = yield* local.app.execute(
                operation.id,
                payload,
                local.actor,
              );
              return yield* toJsonOutput(operation.id, result);
            }),
          ).pipe(Effect.provide(runtimeServices));
        });

      const seedPersonas: CliExecutionService["seedPersonas"] = (
        root,
        personas,
      ) => seedLocalPersonas(root, personas).pipe(Effect.provide(runtimeServices));

      const resetLocalState: CliExecutionService["resetLocal"] = (
        root,
        confirmed,
      ) => resetLocal(root, confirmed).pipe(Effect.provide(runtimeServices));

      const setContext: CliExecutionService["setContext"] = (root, options) =>
        Effect.gen(function* () {
          yield* ensureOwnerBeforePersona(root, options.persona);
          return yield* withLocal(root, options.persona, (local) =>
            Effect.gen(function* () {
              if (options.tenantId !== undefined) {
                yield* local.app.execute(
                  "listWorkspaces",
                  { tenantId: options.tenantId },
                  local.actor,
                );
                local.context.tenantId = options.tenantId;
              }
              if (options.workspaceId !== undefined) {
                yield* local.app.execute(
                  "getWorkspace",
                  {
                    tenantId: local.context.tenantId,
                    id: options.workspaceId,
                  },
                  local.actor,
                );
                local.context.workspaceId = options.workspaceId;
              }
              yield* local.save();
              return {
                organization: local.context.tenantId ?? null,
                workspace: local.context.workspaceId ?? null,
              };
            }),
          ).pipe(Effect.provide(runtimeServices));
        });

      const drainJobs: CliExecutionService["drainJobs"] = (root, options) =>
        Effect.gen(function* () {
          const drainOp = findCliOperationById("drainJobs");
          if (options.profile !== undefined) {
            if (!drainOp) {
              return yield* new CliCommandError({
                  code: "UNKNOWN_OPERATION",
                  message: "Operation drainJobs is not available.",
                });
            }
            return yield* executeOperation(
              drainOp,
              options.tenantId !== undefined
                ? { tenantId: options.tenantId }
                : {},
              {
                profile: options.profile,
                persona: options.persona,
                yes: options.yes,
                dryRun: options.dryRun,
              },
            );
          }

          yield* ensureOwnerBeforePersona(root, options.persona);
          return yield* withLocal(root, options.persona, (local) =>
            Effect.gen(function* () {
              const effectiveTenantId =
                options.tenantId ?? local.context.tenantId;
              if (!local.env) {
                const drained = yield* local.app.execute(
                  "drainJobs",
                  { tenantId: effectiveTenantId },
                  local.actor,
                );
                return drained;
              }
              const drained = yield* drainLocalJobs({
                app: local.app,
                env: local.env,
                actor: local.actor,
                context: { tenantId: effectiveTenantId },
              });
              return drained;
            }),
          ).pipe(Effect.provide(runtimeServices));
        });

      const loginProfile: CliExecutionService["loginProfile"] = (options) =>
        options.tokenEnv !== undefined
          ? loginProfileWithTokenEnv(
              options.profile,
              options.url,
              options.tokenEnv,
            ).pipe(Effect.provide(runtimeServices))
          : loginProfileWithDeviceFlow(options.profile, options.url).pipe(
              Effect.provide(runtimeServices),
            );

      const logoutProfile: CliExecutionService["logoutProfile"] = (profile) =>
        deleteCliProfile(profile).pipe(
          Effect.provide(runtimeServices),
          Effect.as({ profile, loggedOut: true as const }),
        );

      return {
        discoverCapabilities,
        executeOperation,
        seedPersonas,
        resetLocal: resetLocalState,
        setContext,
        drainJobs,
        loginProfile,
        logoutProfile,
      };
    }),
  );
}
