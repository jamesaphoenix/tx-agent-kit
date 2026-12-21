import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Stdio,
  Stream,
} from "effect";
import { Argument, CliConfig, Command, Flag, type CliError } from "effect/cli";
import { HttpClient } from "effect/http";
import {
  type Capability,
  type Operation,
} from "@tx-agent-kit/application";
import {
  LOCAL_PERSONAS,
  LocalDoctor,
  LocalInfra,
  LocalRuntimeError,
  LocalRuntimeLive,
  LocalSeed,
  ProcessSupervisor,
  WorktreeState,
  isLocalPersona,
  redactDatabaseUrlsInText,
  type DoctorReport,
  type LocalPersona,
  type LocalRuntimeFailure,
  type ResetLocalOutcome,
  type RuntimeStatusSnapshot,
  type SeedPersonaOutcome,
} from "@tx-agent-kit/local-runtime";
import type { DomainError, JsonValue } from "@tx-agent-kit/runtime";
import {
  camelToKebab,
  cliCatalog,
  coerceCliFieldValue,
  stringFieldNames,
  findCliOperationById,
  groupCliOperations,
  kebabToCamel,
  operationJsonSchemas,
  operationSummary,
} from "./catalog";
import { drainLocalJobs } from "./jobs";
import { resetLocal, seedLocalPersonas, withLocal } from "./local";
import {
  RemoteTransportError,
  deleteCliProfile,
  executeRemoteOperation,
  fetchRemoteCapabilities,
  loginProfileWithDeviceFlow,
  loginProfileWithTokenEnv,
  readCliProfile,
} from "./transport";

const CLI_VERSION = "0.1.0";

export class CliCommandError extends Schema.TaggedError<CliCommandError>()(
  "CliCommandError",
  {
    code: Schema.String,
    message: Schema.String,
    silent: Schema.optional(Schema.Boolean),
  },
) {}

type CliFailure =
  | CliCommandError
  | LocalRuntimeFailure
  | RemoteTransportError
  | DomainError;

interface CliOutputWriterService {
  readonly writeStdout: (text: string) => Effect.Effect<void, never>;
  readonly writeStderr: (text: string) => Effect.Effect<void, never>;
}

export class CliOutputWriter extends Context.Service<
  CliOutputWriter,
  CliOutputWriterService
>()("@tx-agent-kit/cli/cli/CliOutputWriter") {
  static readonly Live = Layer.succeed(this, {
    writeStdout: (text: string) =>
      Effect.sync(() => {
        process.stdout.write(text);
      }),
    writeStderr: (text: string) =>
      Effect.sync(() => {
        process.stderr.write(text);
      }),
  });
}

interface SharedCliOptions {
  readonly json: boolean;
  readonly human: boolean;
  readonly org: Option.Option<string>;
  readonly workspace: Option.Option<string>;
  readonly profile: Option.Option<string>;
  readonly persona: string;
  readonly yes: boolean;
  readonly dryRun: boolean;
}

export interface CliExecutionService {
  readonly discoverCapabilities: (options: {
    readonly profile?: string | undefined;
    readonly persona: string;
    readonly tenantId?: string | undefined;
    readonly workspaceId?: string | undefined;
  }) => Effect.Effect<readonly Capability[], CliFailure>;
  readonly executeOperation: (
    operation: Operation,
    rawInput: Record<string, JsonValue | undefined>,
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

const REMOTE_CONFIRM_OPERATION_IDS = new Set([
  "checkout",
  "portal",
  "topup",
  "transferOwnership",
]);

export class CliExecution extends Context.Service<
  CliExecution,
  CliExecutionService
>()("@tx-agent-kit/cli/cli/CliExecution") {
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
              let missingKey: string | undefined;
              const resolvedPath = operation.path.replace(
                /:([a-zA-Z]+)/g,
                (_match, key: string) => {
                  const value = rawInput[key];
                  if (typeof value !== "string" && typeof value !== "number") {
                    missingKey = key;
                    return "";
                  }
                  return encodeURIComponent(String(value));
                },
              );
              if (missingKey !== undefined) {
                return yield* new CliCommandError({
                    code: "MISSING_PARAMETER",
                    message: `Missing required parameter: ${missingKey}`,
                  });
              }
              const previewInput: Record<string, JsonValue> = {};
              for (const [key, value] of Object.entries(rawInput)) {
                if (value !== undefined) previewInput[key] = value;
              }
              return {
                mode: "remote",
                operation: operation.id,
                input: previewInput,
                url: `${profile.url}${resolvedPath}`,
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
                const previewInput: Record<string, JsonValue> = {};
                for (const [key, value] of Object.entries(payload)) {
                  if (value !== undefined) previewInput[key] = value;
                }
                const preview: JsonValue = {
                  mode: "local",
                  operation: operation.id,
                  input: previewInput,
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

interface DevStatusPayload extends RuntimeStatusSnapshot {
  readonly running: boolean;
  readonly services: readonly {
    readonly name: string;
    readonly kind: "api" | "worker" | "web" | "mcp";
    readonly running: boolean;
    readonly url: string | null;
  }[];
  readonly ports: {
    readonly api: number;
    readonly web: number;
    readonly dispatcher: number;
    readonly devtoolsMcp: number | null;
  } | null;
}

const buildDevStatusPayload = (
  snapshot: RuntimeStatusSnapshot,
): DevStatusPayload => ({
  ...snapshot,
  running: snapshot.runtime !== null,
  services: snapshot.runtime
    ? [
        ...snapshot.workers.map((name) => ({
          name,
          kind: name === "api" ? ("api" as const) : ("worker" as const),
          running: true,
          url: name === "api" ? snapshot.apiUrl : null,
        })),
        {
          name: "web",
          kind: "web" as const,
          running: true,
          url: snapshot.webUrl,
        },
        ...(snapshot.devtoolsMcpUrl
          ? [
              {
                name: "devtools-mcp",
                kind: "mcp" as const,
                running: true,
                url: snapshot.devtoolsMcpUrl,
              },
            ]
          : []),
      ]
    : [],
  ports: snapshot.worktree
    ? {
        api: snapshot.worktree.ports.api,
        web: snapshot.worktree.ports.web,
        dispatcher: snapshot.worktree.ports.dispatcher,
        devtoolsMcp: snapshot.devtoolsMcpPort,
      }
    : null,
});

const formatDevStatusHuman = (status: DevStatusPayload): string => {
  const lines = [
    `Status:          ${status.running ? "running" : "stopped"}`,
    `Root:            ${status.root}`,
    `Postgres Schema: ${status.postgresSchema ?? "not provisioned"}`,
    `API URL:         ${status.apiUrl ?? "not configured"}`,
    `Web URL:         ${status.webUrl ?? "not configured"}`,
    `DevTools MCP:    ${status.devtoolsMcpUrl ?? "not running"}`,
    `Services:        ${status.services.length > 0 ? status.services.map((s) => s.name).join(", ") : "none"}`,
    `Persona:         ${status.persona} (seeded: ${status.seeded ? "yes" : "no"})`,
    `Organization:    ${status.organization ?? "none"}`,
    `Workspace:       ${status.workspace ?? "none"}`,
  ];
  return lines.join("\n");
};

const formatDoctorHuman = (report: DoctorReport): string => {
  const header = `Doctor (${report.ok ? "OK" : "FAIL"}): ${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail`;
  const lines = report.checks.map((check) => {
    const tag = check.status.toUpperCase().padEnd(4);
    const detail = check.detail ? `\n         -> ${check.detail}` : "";
    return `[${tag}] ${check.id}: ${check.message}${detail}`;
  });
  return [header, ...lines].join("\n");
};

const formatCapabilitiesHuman = (
  items: readonly {
    readonly command: string;
    readonly id: string;
    readonly method: string;
    readonly access: string;
  }[],
): string =>
  items
    .map(
      (item) =>
        `${item.command.padEnd(28)} ${item.id.padEnd(26)} ${item.method.padEnd(6)} ${item.access}`,
    )
    .join("\n");

const emitCommandOutput = <A>(
  commandName: string,
  data: A,
  shared: SharedCliOptions,
  formatHuman?: (value: A) => string,
  /** False when the command is about to fail (for example a failing doctor). */
  ok = true,
): Effect.Effect<void, never, CliOutputWriter> =>
  Effect.gen(function* () {
    const writer = yield* CliOutputWriter;
    if (shared.human && !shared.json) {
      const rendered = formatHuman
        ? formatHuman(data)
        : JSON.stringify(data, null, 2);
      yield* writer.writeStdout(`${rendered}\n`);
      return;
    }
    const envelope = {
      ok,
      data,
      meta: {
        command: commandName,
        version: CLI_VERSION,
      },
    };
    yield* writer.writeStdout(`${JSON.stringify(envelope, null, 2)}\n`);
  });

const readStdinText = (): Effect.Effect<
  string,
  CliCommandError,
  Stdio.Stdio
> =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    return yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(
        (error) =>
          new CliCommandError({
            code: "STDIN_READ_FAILED",
            message: `Failed reading stdin: ${error.message}`,
          }),
      ),
    );
  });

const parseInputPayload = (
  rawInputOption: Option.Option<string>,
): Effect.Effect<
  Record<string, JsonValue | undefined>,
  CliCommandError,
  FileSystem.FileSystem | Stdio.Stdio
> =>
  Effect.gen(function* () {
    if (Option.isNone(rawInputOption)) return {};
    const spec = rawInputOption.value;
    let text: string;
    if (spec === "-") {
      text = yield* readStdinText();
    } else if (spec.startsWith("@")) {
      const fs = yield* FileSystem.FileSystem;
      const filePath = spec.slice(1);
      text = yield* fs.readFileString(filePath, "utf8").pipe(
        Effect.mapError(
          (error) =>
            new CliCommandError({
              code: "INPUT_FILE_FAILED",
              message: `Failed reading input file ${filePath}: ${error.message}`,
            }),
        ),
      );
    } else {
      text = spec;
    }
    const decoded = yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(text).pipe(
      Effect.mapError(
        (error) =>
          new CliCommandError({
            code: "INVALID_JSON_INPUT",
            message: `Invalid JSON input: ${error.message}`,
          }),
      ),
    );
    return { ...decoded };
  });

const RESERVED_FLAG_NAMES = new Set([
  "input",
  "org",
  "workspace",
  "profile",
  "persona",
  "yes",
  "dry-run",
  "json",
  "human",
  "help",
  "version",
]);

const rootBaseCommand = Command.make("tx-kit").pipe(
  Command.withDescription(
    "Node.js + Postgres Effect 4 SaaS CLI (local worktree-isolated by default, explicit remote profiles)",
  ),
  Command.withSharedFlags({
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Emit structured JSON output"),
    ),
    human: Flag.Boolean("human").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Emit human-readable output"),
    ),
    org: Flag.String("org").pipe(
      Flag.optional,
      Flag.withDescription("Organization / tenant ID override"),
    ),
    workspace: Flag.String("workspace").pipe(
      Flag.optional,
      Flag.withDescription("Workspace ID override"),
    ),
    profile: Flag.String("profile").pipe(
      Flag.optional,
      Flag.withDescription("Remote CLI profile name"),
    ),
    persona: Flag.String("persona").pipe(
      Flag.withDefault("owner"),
      Flag.withDescription("Local persona (owner, admin, member)"),
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Confirm destructive or billable operations"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Validate and preview request without executing"),
    ),
  }),
  Command.withHandler((shared) =>
    emitCommandOutput(
      "",
      {
        usage:
          "pnpm cli <group> <command> [--input JSON|@file|-] [--org ID] [--workspace ID] [--profile NAME]",
        default: "Direct local application execution, isolated per Git worktree.",
        commands: cliCatalog().map(operationSummary),
        utilities: [
          "ops list [--static] [--json]",
          "ops schema <operation>",
          "ops call <operation> [--input JSON|@file|-]",
          "api list",
          "api schema <operation>",
          "api call <operation>",
          "dev status [--json|--human]",
          "dev seed [--all]",
          "dev doctor [--json|--human]",
          "dev reset --yes",
          "context set --org ID --workspace ID",
          "context show",
          "auth login --profile NAME --url URL [--token-env VAR]",
          "auth logout --profile NAME",
          "jobs drain",
          "setup status",
          "setup doctor",
        ],
      },
      shared,
    ),
  ),
);

// --- dev subcommands ---

const devStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    // Strictly read-only: only reads config and state manifests, never seeds or mutates storage.
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const root = yield* state.repositoryRoot();
    const snapshot = yield* state.readStatusSnapshot(root, shared.persona);
    const payload = buildDevStatusPayload(snapshot);
    yield* emitCommandOutput("dev status", payload, shared, formatDevStatusHuman);
  }),
).pipe(
  Command.withDescription(
    "Read-only status of local worktree runtime, ports, DB schema, and DevTools MCP",
  ),
);

const devSeedCommand = Command.make(
  "seed",
  {
    all: Flag.Boolean("all").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Seed all local personas (owner, admin, member)"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const state = yield* WorktreeState;
      const exec = yield* CliExecution;
      const root = yield* state.repositoryRoot();
      let personas: readonly LocalPersona[];
      if (config.all) {
        personas = LOCAL_PERSONAS;
      } else {
        if (!isLocalPersona(shared.persona)) {
          return yield* new LocalRuntimeError({
              code: "INVALID_PERSONA",
              message: "Expected owner, admin or member persona.",
            });
        }
        personas = [shared.persona];
      }
      const seeded = yield* exec.seedPersonas(root, personas);
      const primary = seeded[seeded.length - 1];
      yield* emitCommandOutput(
        "dev seed",
        {
          mode: "local",
          root,
          seeded,
          persona: primary?.persona ?? shared.persona,
          organization: primary?.organization ?? null,
          workspace: primary?.workspace ?? null,
        },
        shared,
      );
    }),
).pipe(
  Command.withDescription(
    "Explicitly seed local development personas, organization, workspace, and credits",
  ),
);

const devDoctorCommand = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const doctor = yield* LocalDoctor;
    const root = yield* state.repositoryRoot();
    const report = yield* doctor.runDoctor(root);
    yield* emitCommandOutput("dev doctor", report, shared, formatDoctorHuman, report.ok);
    if (!report.ok) {
      return yield* new CliCommandError({
          code: "DOCTOR_FAILED",
          message: `Doctor reported ${report.summary.fail} failing check(s).`,
          silent: true,
        });
    }
  }),
).pipe(
  Command.withDescription(
    "Run read-only local worktree health and readiness diagnostics",
  ),
);

const devResetCommand = Command.make("reset", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const exec = yield* CliExecution;
    const root = yield* state.repositoryRoot();
    const outcome = yield* exec.resetLocal(root, shared.yes);
    yield* emitCommandOutput("dev reset", outcome, shared);
  }),
).pipe(
  Command.withDescription("Reset local worktree database and persona state (requires --yes)"),
);

const devCommand = Command.make("dev").pipe(
  Command.withDescription("Local worktree development status, seeding, diagnostics, and reset"),
  Command.withSubcommands([
    devStatusCommand,
    devSeedCommand,
    devDoctorCommand,
    devResetCommand,
  ]),
);

// --- ops and api discovery/call commands ---

const makeDiscoveryGroupCommand = <const Name extends "ops" | "api">(
  groupName: Name,
) => {
  const listCmd = Command.make(
    "list",
    {
      staticOnly: Flag.Boolean("static").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "List static CLI catalog without booting local runtime or contacting remote API",
        ),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        if (config.staticOnly) {
          const items = cliCatalog().map(operationSummary);
          yield* emitCommandOutput(
            `${groupName} list`,
            items,
            shared,
            formatCapabilitiesHuman,
          );
          return;
        }
        const exec = yield* CliExecution;
        const items = yield* exec.discoverCapabilities({
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          tenantId: Option.getOrUndefined(shared.org),
          workspaceId: Option.getOrUndefined(shared.workspace),
        });
        yield* emitCommandOutput(
          `${groupName} list`,
          items,
          shared,
          formatCapabilitiesHuman,
        );
      }),
  ).pipe(
    Command.withDescription("Discover authorised CLI operations"),
  );

  const schemaCmd = Command.make(
    "schema",
    {
      operation: Argument.String("operation").pipe(
        Argument.withDescription("Operation ID to inspect"),
      ),
      staticOnly: Flag.Boolean("static").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Inspect static schema without live capability check"),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const op = findCliOperationById(config.operation);
        if (!op) {
          return yield* new CliCommandError({
              code: "UNKNOWN_OPERATION",
              message: `Unknown operation: ${config.operation}`,
            });
        }
        if (!config.staticOnly) {
          const exec = yield* CliExecution;
          const live = yield* exec.discoverCapabilities({
            profile: Option.getOrUndefined(shared.profile),
            persona: shared.persona,
            tenantId: Option.getOrUndefined(shared.org),
            workspaceId: Option.getOrUndefined(shared.workspace),
          });
          if (!live.some((item) => item.id === op.id)) {
            return yield* new CliCommandError({
                code: "FORBIDDEN_OPERATION",
                message:
                  "Operation is not available to this identity/context.",
              });
          }
        }
        yield* emitCommandOutput(
          `${groupName} schema`,
          operationJsonSchemas(op),
          shared,
        );
      }),
  ).pipe(
    Command.withDescription("Emit JSON Schema for an operation's input and output"),
  );

  const callCmd = Command.make(
    "call",
    {
      operation: Argument.String("operation").pipe(
        Argument.withDescription("Operation ID to execute"),
      ),
      input: Flag.String("input").pipe(
        Flag.optional,
        Flag.withDescription("JSON payload string, @file path, or - for stdin"),
      ),
      field: Flag.KeyValuePair("field").pipe(
        Flag.withDefault<Record<string, string>>({}),
        Flag.withDescription("Field key=value override(s)"),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const op = findCliOperationById(config.operation);
        if (!op) {
          return yield* new CliCommandError({
              code: "UNKNOWN_OPERATION",
              message: `Unknown operation: ${config.operation}`,
            });
        }
        const payload = yield* parseInputPayload(config.input);
        const stringFields = stringFieldNames(op);
        for (const [rawKey, rawValue] of Object.entries(config.field)) {
          const key = kebabToCamel(rawKey);
          payload[key] = coerceCliFieldValue(key, rawValue, stringFields);
        }
        if (Option.isSome(shared.org)) {
          payload.tenantId = shared.org.value;
        }
        if (Option.isSome(shared.workspace)) {
          payload.workspaceId = shared.workspace.value;
        }
        const exec = yield* CliExecution;
        const result = yield* exec.executeOperation(op, payload, {
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          yes: shared.yes,
          dryRun: shared.dryRun,
        });
        yield* emitCommandOutput(`${groupName} call`, result, shared);
      }),
  ).pipe(
    Command.withDescription("Invoke an operation by ID with structured JSON input"),
  );

  return Command.make(groupName).pipe(
    Command.withDescription(
      groupName === "ops"
        ? "Discover, inspect, and invoke authorised application operations"
        : "Alias for ops (discover, inspect, and invoke authorised operations)",
    ),
    Command.withSubcommands([listCmd, schemaCmd, callCmd]),
  );
};

const opsCommand = makeDiscoveryGroupCommand("ops");
const apiCommand = makeDiscoveryGroupCommand("api");

// --- auth subcommands ---

const authLoginCommand = Command.make(
  "login",
  {
    url: Flag.String("url").pipe(
      Flag.withDescription("Remote API origin URL (HTTPS, or localhost HTTP)"),
    ),
    tokenEnv: Flag.String("token-env").pipe(
      Flag.optional,
      Flag.withDescription(
        "Environment variable name containing a pre-issued bearer token",
      ),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      if (Option.isNone(shared.profile)) {
        return yield* new CliCommandError({
            code: "PROFILE_REQUIRED",
            message: "Remote login requires --profile NAME --url URL.",
          });
      }
      const exec = yield* CliExecution;
      const outcome = yield* exec.loginProfile({
        profile: shared.profile.value,
        url: config.url,
        tokenEnv: Option.getOrUndefined(config.tokenEnv),
      });
      yield* emitCommandOutput("auth login", outcome, shared);
    }),
).pipe(Command.withDescription("Authenticate and store a named remote CLI profile"));

const authLogoutCommand = Command.make("logout", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    if (Option.isNone(shared.profile)) {
      return yield* new CliCommandError({
          code: "PROFILE_REQUIRED",
          message: "Logout requires --profile NAME.",
        });
    }
    const exec = yield* CliExecution;
    const outcome = yield* exec.logoutProfile(shared.profile.value);
    yield* emitCommandOutput("auth logout", outcome, shared);
  }),
).pipe(Command.withDescription("Remove stored credentials for a named remote CLI profile"));

const authCommand = Command.make("auth").pipe(
  Command.withDescription("Manage named remote CLI profiles"),
  Command.withSubcommands([authLoginCommand, authLogoutCommand]),
);

// --- context subcommands ---

const contextSetCommand = Command.make("set", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const exec = yield* CliExecution;
    const root = yield* state.repositoryRoot();
    const outcome = yield* exec.setContext(root, {
      persona: shared.persona,
      tenantId: Option.getOrUndefined(shared.org),
      workspaceId: Option.getOrUndefined(shared.workspace),
    });
    yield* emitCommandOutput("context set", outcome, shared);
  }),
).pipe(Command.withDescription("Persist active organization and workspace for the local persona"));

const contextShowCommand = Command.make("show", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const root = yield* state.repositoryRoot();
    const snapshot = yield* state.readStatusSnapshot(root, shared.persona);
    yield* emitCommandOutput(
      "context show",
      {
        persona: snapshot.persona,
        organization: snapshot.organization,
        workspace: snapshot.workspace,
        seeded: snapshot.seeded,
      },
      shared,
    );
  }),
).pipe(Command.withDescription("Display active local persona context (read-only)"));

const contextCommand = Command.make("context").pipe(
  Command.withDescription("Inspect or update active local organization and workspace context"),
  Command.withSubcommands([contextSetCommand, contextShowCommand]),
);

// --- setup subcommands ---

const setupStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const root = yield* state.repositoryRoot();
    const execution = yield* state.readExecutionConfiguration(root);
    const observability = yield* state.readObservabilityConfiguration(root);
    const missing = execution.temporal === null ? ["temporal"] : [];
    yield* emitCommandOutput(
      "setup status",
      { database: "postgres" as const, execution, observability, missing },
      shared,
    );
  }),
).pipe(Command.withDescription("Show saved execution and observability setup choices"));

const setupDoctorCommand = Command.make(
  "doctor",
  {
    environment: Flag.Literals("environment", [
      "local",
      "staging",
      "prod",
    ]).pipe(
      Flag.withDefault("local"),
      Flag.withDescription("Target environment to check"),
    ),
    connect: Flag.Boolean("connect").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run read-only connectivity checks with injected secrets"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const state = yield* WorktreeState;
      const root = yield* state.repositoryRoot();
      if (config.environment === "local" && !config.connect) {
        const doctor = yield* LocalDoctor;
        const report = yield* doctor.runDoctor(root);
        yield* emitCommandOutput(
          "setup doctor",
          report,
          shared,
          formatDoctorHuman,
          report.ok,
        );
        if (!report.ok) {
          return yield* new CliCommandError({
              code: "DOCTOR_FAILED",
              message: `Doctor reported ${report.summary.fail} failing check(s).`,
              silent: true,
            });
        }
        return;
      }
      const processes = yield* ProcessSupervisor;
      const args = [
        "exec",
        "tsx",
        "scripts/setup.ts",
        "doctor",
        "--environment",
        config.environment,
        ...(config.connect ? ["--connect"] : []),
        ...(shared.json || !shared.human ? ["--json"] : []),
      ];
      yield* processes.runCommand("pnpm", args, { cwd: root });
    }),
).pipe(Command.withDescription("Run setup readiness diagnostics"));

const setupCommand = Command.make("setup").pipe(
  Command.withDescription("Inspect project setup status and readiness diagnostics"),
  Command.withSubcommands([setupStatusCommand, setupDoctorCommand]),
);

// --- dynamic operation group commands ---

type OperationSubcommand = Command.Command<
  string,
  {
    readonly input: Option.Option<string>;
    readonly fields: { readonly [key: string]: Option.Option<string> };
  },
  {},
  CliFailure,
  | CliExecution
  | CliOutputWriter
  | WorktreeState
  | FileSystem.FileSystem
  | Stdio.Stdio
  | Command.CommandContext<"tx-kit">
>;

const buildOperationSubcommand = (
  actionName: string,
  operation: Operation,
): OperationSubcommand => {
  const fieldsConfig: Record<string, Flag.Flag<Option.Option<string>>> = {};
  for (const fieldName of Object.keys(operation.input.fields)) {
    if (RESERVED_FLAG_NAMES.has(fieldName)) continue;
    const kebab = camelToKebab(fieldName);
    const base = Flag.String(fieldName);
    const withAlias =
      kebab !== fieldName && !RESERVED_FLAG_NAMES.has(kebab)
        ? base.pipe(Flag.withAlias(kebab))
        : base;
    fieldsConfig[fieldName] = withAlias.pipe(Flag.optional);
  }

  return Command.make(
    actionName,
    {
      input: Flag.String("input").pipe(
        Flag.optional,
        Flag.withDescription("JSON payload string, @file path, or - for stdin"),
      ),
      fields: fieldsConfig,
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const payload = yield* parseInputPayload(config.input);
        const stringFields = stringFieldNames(operation);
        for (const [fieldName, valueOpt] of Object.entries(config.fields)) {
          if (Option.isSome(valueOpt)) {
            payload[fieldName] = coerceCliFieldValue(fieldName, valueOpt.value, stringFields);
          }
        }
        if (Option.isSome(shared.org)) {
          payload.tenantId = shared.org.value;
        }
        if (Option.isSome(shared.workspace)) {
          payload.workspaceId = shared.workspace.value;
        }
        const exec = yield* CliExecution;
        const result = yield* exec.executeOperation(operation, payload, {
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          yes: shared.yes,
          dryRun: shared.dryRun,
        });
        yield* emitCommandOutput(operation.command, result, shared);
      }),
  ).pipe(
    Command.withDescription(`${operation.method} ${operation.path} (${operation.id})`),
  );
};

const makeJobsDrainSubcommand = (actionName: string): OperationSubcommand => {
  const fields: Record<string, Flag.Flag<Option.Option<string>>> = {
    tenantId: Flag.String("tenantId").pipe(
      Flag.withAlias("tenant-id"),
      Flag.optional,
    ),
  };
  return Command.make(
    actionName,
    {
      input: Flag.String("input").pipe(
        Flag.optional,
        Flag.withDescription("JSON payload string, @file path, or - for stdin"),
      ),
      fields,
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const payload = yield* parseInputPayload(config.input);
        const tenantFromField = Option.getOrUndefined(
          config.fields.tenantId ?? Option.none(),
        );
        const tenantFromInput =
          typeof payload.tenantId === "string" ? payload.tenantId : undefined;
        const tenantId =
          Option.getOrUndefined(shared.org) ??
          tenantFromField ??
          tenantFromInput;
        const state = yield* WorktreeState;
        const exec = yield* CliExecution;
        const root = Option.isSome(shared.profile)
          ? ""
          : yield* state.repositoryRoot();
        const result = yield* exec.drainJobs(root, {
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          tenantId,
          yes: shared.yes,
          dryRun: shared.dryRun,
        });
        yield* emitCommandOutput("jobs drain", result, shared);
      }),
  ).pipe(
    Command.withDescription("Drain pending local or remote outbox/email jobs"),
  );
};

const jobsDrainSubcommand = makeJobsDrainSubcommand("drain");

const buildOperationGroupCommands = () => {
  const grouped = groupCliOperations();
  const commands: Command.Command<
    string,
    {},
    {},
    CliFailure,
    | CliExecution
    | CliOutputWriter
    | WorktreeState
    | FileSystem.FileSystem
    | Stdio.Stdio
    | Command.CommandContext<"tx-kit">
  >[] = [];

  for (const [groupName, ops] of grouped) {
    const subcommands: OperationSubcommand[] = ops.map((operation) => {
      const actionName = operation.command.split(" ")[1] ?? operation.id;
      if (groupName === "jobs" && actionName === "drain") {
        return jobsDrainSubcommand;
      }
      return buildOperationSubcommand(actionName, operation);
    });
    const groupCmd = Command.make(groupName).pipe(
      Command.withDescription(`${groupName} operations`),
      Command.withSubcommands(subcommands),
    );
    commands.push(groupCmd);
  }
  return commands;
};

const operationGroupCommands = buildOperationGroupCommands();

const rootCommand = rootBaseCommand.pipe(
  Command.withSubcommands([
    {
      group: "Development",
      commands: [devCommand, contextCommand, setupCommand],
    },
    {
      group: "Operations",
      commands: [opsCommand, apiCommand],
    },
    {
      group: "Authentication",
      commands: [authCommand],
    },
    {
      group: "Resources",
      commands: operationGroupCommands,
    },
  ]),
);

const formatErrorDetails = (
  error: CliFailure | CliError.CliError,
): {
  readonly code: string;
  readonly message: string;
  readonly silent: boolean;
} => {
  if (error._tag === "CliCommandError") {
    return {
      code: error.code,
      message: redactDatabaseUrlsInText(error.message),
      silent: error.silent === true,
    };
  }
  if ("code" in error && typeof error.code === "string") {
    return {
      code: error.code,
      message: redactDatabaseUrlsInText(error.message),
      silent: false,
    };
  }
  return {
    code: error._tag,
    message: redactDatabaseUrlsInText(error.message),
    silent: false,
  };
};

export const CliConfigLayer = CliConfig.layer();

export const CliLiveLayer = Layer.mergeAll(
  CliExecution.Live,
  CliOutputWriter.Live,
).pipe(
  Layer.provideMerge(LocalRuntimeLive),
  Layer.provideMerge(CliConfigLayer),
);

export const runCliWithArgs = (
  args: readonly string[],
): Effect.Effect<
  void,
  never,
  | Command.Environment
  | CliExecution
  | CliOutputWriter
  | WorktreeState
  | LocalDoctor
  | ProcessSupervisor
> =>
  Command.runWith(rootCommand, {
    version: CLI_VERSION,
    renderErrors: false,
  })(args).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const details = formatErrorDetails(error);
        if (!details.silent) {
          const writer = yield* CliOutputWriter;
          const commandLabel = args.filter((arg) => !arg.startsWith("-")).slice(0, 2).join(" ");
          const humanMode = args.includes("--human") && !args.includes("--json");
          if (humanMode) {
            yield* writer.writeStderr(`Error [${details.code}]: ${details.message}\n`);
          } else {
            yield* writer.writeStderr(
              `${JSON.stringify(
                {
                  ok: false,
                  error: {
                    code: details.code,
                    message: details.message,
                  },
                  meta: {
                    command: commandLabel,
                    version: CLI_VERSION,
                  },
                },
                null,
                2,
              )}\n`,
            );
          }
        }
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      }),
    ),
  );

export const runCliMain = (): Effect.Effect<
  void,
  never,
  Layer.Success<typeof CliLiveLayer>
> =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const args = yield* stdio.args;
    yield* runCliWithArgs(args);
  });
