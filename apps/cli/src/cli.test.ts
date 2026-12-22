import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Stdio,
  Stream,
  Terminal,
  type Cause,
} from "effect";
import { TerminalCapabilities } from "effect/cli";
import {
  LocalRuntimeLive,
  WorktreeState,
  ensureWorktreeContext,
  type LocalPersona,
} from "@tx-agent-kit/local-runtime";
import type {
  Capability,
  Operation,
} from "@tx-agent-kit/application";
import type { JsonValue } from "@tx-agent-kit/runtime";
import { CliConfigLayer, runCliWithArgs } from "./cli";
import { CliCommandError } from "./errors";
import { CliExecution, type CliExecutionService } from "./execution";
import { CliOutputWriter } from "./output";

interface RecordedCalls {
  seedCalls: Array<{ root: string; personas: readonly LocalPersona[] }>;
  discoverCalls: Array<{
    profile?: string | undefined;
    persona: LocalPersona;
    tenantId?: string | undefined;
    workspaceId?: string | undefined;
  }>;
  executeCalls: Array<{
    operationId: string;
    input: Record<string, JsonValue | undefined>;
    profile?: string | undefined;
    persona: LocalPersona;
    yes: boolean;
    dryRun: boolean;
  }>;
  loginCalls: Array<{
    profile: string;
    url: string;
    tokenEnv?: string | undefined;
  }>;
  logoutCalls: string[];
  drainCalls: Array<{
    root: string;
    profile?: string | undefined;
    persona: LocalPersona;
    tenantId?: string | undefined;
  }>;
}

const makeTempGitRepo = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "tx-cli-test-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return await realpath(dir);
};

const makeTestHarness = (
  repoRoot: string,
  options: {
    readonly stdinText?: string | undefined;
    readonly capabilities?: readonly Capability[] | undefined;
    readonly executeResult?: JsonValue | undefined;
    readonly executeError?: CliCommandError | undefined;
    /** What a person at a terminal presses. Without it nobody is there to ask. */
    readonly keys?: readonly string[] | undefined;
  } = {},
) => {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const calls: RecordedCalls = {
    seedCalls: [],
    discoverCalls: [],
    executeCalls: [],
    loginCalls: [],
    logoutCalls: [],
    drainCalls: [],
  };

  const executionService: CliExecutionService = {
    discoverCapabilities: (opts) =>
      Effect.sync(() => {
        calls.discoverCalls.push(opts);
        return (
          options.capabilities ?? [
            {
              id: "getCreditAccount",
              command: "credits balance",
              method: "GET",
              path: "/api/organizations/:tenantId/credits",
              access: "member",
              status: "allowed",
              effects: {
                readOnly: true,
                billable: false,
                destructive: false,
                idempotent: true,
              },
              surfaces: ["api", "sdk", "cli", "mcp"],
            },
            {
              id: "createWorkspace",
              command: "workspace create",
              method: "POST",
              path: "/api/organizations/:tenantId/workspaces",
              access: "admin",
              status: "allowed",
              effects: {
                readOnly: false,
                billable: false,
                destructive: false,
                idempotent: false,
              },
              surfaces: ["api", "sdk", "cli", "mcp"],
            },
          ]
        );
      }),
    executeOperation: (operation: Operation, rawInput, opts) =>
      options.executeError
        ? Effect.fail(options.executeError)
        : Effect.sync(() => {
            calls.executeCalls.push({
              operationId: operation.id,
              input: rawInput,
              profile: opts.profile,
              persona: opts.persona,
              yes: opts.yes,
              dryRun: opts.dryRun,
            });
            return options.executeResult ?? { ok: true, id: operation.id };
          }),
    seedPersonas: (root, personas) =>
      Effect.sync(() => {
        calls.seedCalls.push({ root, personas });
        return personas.map((persona) => ({
          persona,
          email: `${persona}@local.example.test`,
          organization: "org_seeded",
          workspace: "ws_seeded",
        }));
      }),
    resetLocal: (root, confirmed) =>
      confirmed
        ? Effect.succeed({ reset: true as const, root })
        : Effect.fail(
            new CliCommandError({
              code: "CONFIRMATION_REQUIRED",
              message: "Use --yes to reset this worktree's local data.",
            }),
          ),
    setContext: (_root, opts) =>
      Effect.succeed({
        organization: opts.tenantId ?? "org_existing",
        workspace: opts.workspaceId ?? "ws_existing",
      }),
    drainJobs: (root, opts) =>
      Effect.sync(() => {
        calls.drainCalls.push({
          root,
          profile: opts.profile,
          persona: opts.persona,
          tenantId: opts.tenantId,
        });
        return { delivered: 2, failed: 0, emailsSent: 1 };
      }),
    loginProfile: (opts) =>
      Effect.sync(() => {
        calls.loginCalls.push(opts);
        return { profile: opts.profile, authenticated: true as const };
      }),
    logoutProfile: (profile) =>
      Effect.sync(() => {
        calls.logoutCalls.push(profile);
        return { profile, loggedOut: true as const };
      }),
  };

  // Override repositoryRoot on WorktreeState so tests never depend on process.cwd().
  const localRuntime = Layer.effect(
    WorktreeState,
    Effect.gen(function* () {
      const real = yield* WorktreeState;
      return {
        ...real,
        repositoryRoot: () => Effect.succeed(repoRoot),
      };
    }),
  ).pipe(Layer.provideMerge(LocalRuntimeLive));

  const stdioOverride =
    options.stdinText !== undefined
      ? Stdio.layerTest({
          stdin: Stream.make(new TextEncoder().encode(options.stdinText)),
        })
      : Layer.empty;

  const terminalOverride = Layer.mergeAll(
    Layer.effect(
      Terminal.Terminal,
      Effect.gen(function* () {
        const input = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>();
        yield* Queue.offerAll(
          input,
          (options.keys ?? []).map((name) => ({
            input: Option.some(name),
            key: { name, ctrl: false, meta: false, shift: false },
          })),
        );
        return Terminal.make({
          columns: Effect.succeed(100),
          rows: Effect.succeed(30),
          size: Effect.die("unused"),
          readInput: Effect.succeed(input),
          readLine: Effect.die("unused"),
          display: (text) =>
            Effect.sync(() => {
              stdoutChunks.push(text);
            }),
        });
      }),
    ),
    Layer.succeed(TerminalCapabilities.TerminalCapabilities, {
      canColor: false,
      canAnimate: false,
      canPrompt: options.keys !== undefined,
    }),
  );

  const testLayer = Layer.mergeAll(
    localRuntime,
    Layer.succeed(CliExecution, executionService),
    Layer.succeed(CliOutputWriter, {
      writeStdout: (text) =>
        Effect.sync(() => {
          stdoutChunks.push(text);
        }),
      writeStderr: (text) =>
        Effect.sync(() => {
          stderrChunks.push(text);
        }),
    }),
    CliConfigLayer,
    terminalOverride,
    stdioOverride,
  );

  return {
    calls,
    run: (args: readonly string[]) =>
      Effect.runPromise(
        runCliWithArgs(args).pipe(Effect.provide(testLayer)),
      ),
    stdout: () => stdoutChunks.join(""),
    stderr: () => stderrChunks.join(""),
  };
};

const decodeOutput = <A>(schema: Schema.Decoder<A>, text: string): A =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text);

describe("tx-kit Effect 4 CLI", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    process.exitCode = undefined;
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps dev status strictly read-only and never seeds or writes state", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const harness = makeTestHarness(repo);
    await harness.run(["dev", "status", "--json"]);

    expect(harness.calls.seedCalls).toHaveLength(0);
    expect(harness.calls.executeCalls).toHaveLength(0);
    expect(harness.calls.discoverCalls).toHaveLength(0);

    // Ensure no state directory or secret file was created on disk.
    const entries = await readdir(repo);
    expect(entries).not.toContain("state");
    expect(entries).not.toContain("apps");

    const parsed = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Json,
        meta: Schema.Struct({ command: Schema.String, version: Schema.String }),
      }),
      harness.stdout(),
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.meta).toEqual({ command: "dev status", version: "0.1.0" });
    expect(parsed.data).toEqual({
      root: repo,
      worktreeId: null,
      postgresSchema: null,
      postgresUrls: null,
      apiUrl: null,
      webUrl: null,
      devtoolsMcpUrl: null,
      runtime: null,
      persona: "owner",
      organization: null,
      workspace: null,
      seeded: false,
      temporal: null,
    });
  });

  it("shows a running stack to people", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const { schema, ports } = await ensureWorktreeContext(repo);
    await writeFile(
      join(repo, "state/runtime.json"),
      JSON.stringify({
        root: repo,
        pid: process.pid,
        startedAt: "2026-12-19T13:00:00.000Z",
        services: ["api", "worker", "web"],
      }),
    );
    const harness = makeTestHarness(repo);
    await harness.run(["dev", "status", "--human"]);
    expect(harness.stdout()).toBe(
      [
        "Status:          running",
        "Services:        api, worker, web",
        `Root:            ${repo}`,
        `Postgres Schema: ${schema}`,
        `API URL:         http://127.0.0.1:${ports.api}`,
        `Web URL:         http://localhost:${ports.web}`,
        `DevTools MCP:    http://127.0.0.1:${ports.devtoolsMcp}/mcp`,
        "Persona:         owner (seeded: no)",
        "Organization:    none",
        "Workspace:       none",
        "",
      ].join("\n"),
    );
  });

  it("seeds explicitly only via dev seed and supports --all", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const single = makeTestHarness(repo);
    await single.run(["dev", "seed", "--json"]);
    expect(single.calls.seedCalls).toEqual([{ root: repo, personas: ["owner"] }]);
    const singleOut = decodeOutput(
      Schema.Struct({ ok: Schema.Boolean, data: Schema.Json }),
      single.stdout(),
    );
    expect(singleOut).toEqual({
      ok: true,
      data: {
        root: repo,
        seeded: [
          {
            persona: "owner",
            email: "owner@local.example.test",
            organization: "org_seeded",
            workspace: "ws_seeded",
          },
        ],
      },
    });

    const all = makeTestHarness(repo);
    await all.run(["dev", "seed", "--all", "--json"]);
    expect(all.calls.seedCalls).toEqual([
      { root: repo, personas: ["owner", "admin", "member"] },
    ]);
  });

  it("supports ops list discovery (static and live) and api list alias", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const staticHarness = makeTestHarness(repo);
    await staticHarness.run(["ops", "list", "--static", "--json"]);
    expect(staticHarness.calls.discoverCalls).toHaveLength(0);
    const staticOut = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Array(Schema.Struct({ id: Schema.String })),
        meta: Schema.Struct({ command: Schema.String }),
      }),
      staticHarness.stdout(),
    );
    expect(staticOut.ok).toBe(true);
    expect(staticOut.meta.command).toBe("ops list");
    expect(staticOut.data.some((op) => op.id === "createWorkspace")).toBe(true);
    expect(staticOut.data.some((op) => op.id === "getCreditAccount")).toBe(true);

    const liveHarness = makeTestHarness(repo);
    await liveHarness.run([
      "ops",
      "list",
      "--json",
      "--org",
      "org_42",
      "--workspace",
      "ws_7",
    ]);
    expect(liveHarness.calls.discoverCalls).toEqual([
      {
        profile: undefined,
        persona: "owner",
        tenantId: "org_42",
        workspaceId: "ws_7",
      },
    ]);
    const liveOut = decodeOutput(
      Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
      liveHarness.stdout(),
    );
    expect(liveOut.data.map((item) => item.id)).toEqual([
      "getCreditAccount",
      "createWorkspace",
    ]);

    const aliasHarness = makeTestHarness(repo);
    await aliasHarness.run(["api", "list", "--json"]);
    expect(aliasHarness.calls.discoverCalls).toHaveLength(1);
    expect(JSON.parse(aliasHarness.stdout()).meta.command).toBe("api list");
  });

  it("emits operation JSON schemas and invokes operations via ops call, @file, stdin, and resource commands", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    // ops schema
    const schemaHarness = makeTestHarness(repo);
    await schemaHarness.run(["ops", "schema", "createWorkspace", "--static", "--json"]);
    const schemaOut = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Struct({
          input: Schema.Struct({ type: Schema.String }),
          output: Schema.Struct({ type: Schema.String }),
        }),
      }),
      schemaHarness.stdout(),
    );
    expect(schemaOut.ok).toBe(true);
    expect(schemaOut.data.input.type).toBe("object");
    expect(schemaOut.data.output.type).toBe("object");

    // ops call with inline JSON + --org
    const callHarness = makeTestHarness(repo, {
      executeResult: { id: "ws_new", name: "Alpha" },
    });
    await callHarness.run([
      "ops",
      "call",
      "createWorkspace",
      "--input",
      '{"name":"Alpha"}',
      "--org",
      "org_1",
      "--json",
    ]);
    expect(callHarness.calls.executeCalls[0]).toMatchObject({
      operationId: "createWorkspace",
      input: { name: "Alpha", tenantId: "org_1" },
    });

    // ops call with @file via Effect FileSystem
    const payloadFile = join(repo, "request.json");
    await writeFile(payloadFile, JSON.stringify({ name: "FromFile" }) + "\n");
    const fileHarness = makeTestHarness(repo);
    await fileHarness.run([
      "ops",
      "call",
      "createWorkspace",
      "--input",
      `@${payloadFile}`,
      "--org",
      "org_file",
    ]);
    expect(fileHarness.calls.executeCalls[0]?.input).toEqual({
      name: "FromFile",
      tenantId: "org_file",
    });

    // ops call with - via Effect Stdio stdin
    const stdinHarness = makeTestHarness(repo, {
      stdinText: '{"name":"FromStdin"}',
    });
    await stdinHarness.run([
      "ops",
      "call",
      "createWorkspace",
      "--input",
      "-",
      "--org",
      "org_stdin",
    ]);
    expect(stdinHarness.calls.executeCalls[0]?.input).toEqual({
      name: "FromStdin",
      tenantId: "org_stdin",
    });

    // Dynamic resource subcommand: workspace create --name "Beta" --org org_2
    const resourceHarness = makeTestHarness(repo);
    await resourceHarness.run([
      "workspace",
      "create",
      "--name",
      "Beta",
      "--org",
      "org_2",
      "--json",
    ]);
    expect(resourceHarness.calls.executeCalls[0]).toMatchObject({
      operationId: "createWorkspace",
      input: { name: "Beta", tenantId: "org_2" },
    });
  });

  it("prints a page and tells people how to get the next one, but keeps JSON output pure", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const page = {
      items: [{ id: "feature_1" }],
      nextCursor: "eyJwYWdlIjoyfQ",
      prevCursor: null,
      hasMore: true,
      limit: 1,
    };
    const print = async (executeResult: JsonValue, ...args: string[]) => {
      const harness = makeTestHarness(repo, { executeResult });
      await harness.run([...args, "--org", "org_1"]);
      return harness.stdout();
    };

    expect(await print(page, "features", "list", "--human")).toBe(
      `${JSON.stringify(page, null, 2)}\nMore rows: run this again with --cursor eyJwYWdlIjoyfQ\n`,
    );
    expect(await print(page, "ops", "call", "listFeatures", "--human")).toContain(
      "\nMore rows: run this again with --field cursor=eyJwYWdlIjoyfQ\n",
    );
    expect(
      await print({ ...page, nextCursor: null }, "features", "list", "--human"),
    ).not.toContain("More rows");
    expect(JSON.parse(await print(page, "features", "list"))).toMatchObject({
      ok: true,
      data: page,
    });
  });

  it("passes the paging, sorting and filter flags of a list to the operation", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const harness = makeTestHarness(repo);
    await harness.run([
      "features",
      "list",
      "--org",
      "org_1",
      "--limit",
      "5",
      "--sort-by",
      "title",
      "--filters",
      '{"status":{"eq":"open"}}',
      "--include-total",
      "true",
      "--cursor",
      "eyJwYWdlIjoyfQ",
    ]);
    expect(harness.calls.executeCalls[0].input).toEqual({
      tenantId: "org_1",
      limit: 5,
      sortBy: "title",
      filters: { status: { eq: "open" } },
      includeTotal: true,
      cursor: "eyJwYWdlIjoyfQ",
    });
  });

  it("handles auth login/logout, jobs drain, dev doctor, and structured errors", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const authHarness = makeTestHarness(repo);
    await authHarness.run([
      "auth",
      "login",
      "--profile",
      "staging",
      "--url",
      "https://staging.example.test",
      "--token-env",
      "STAGING_TOKEN",
      "--json",
    ]);
    expect(authHarness.calls.loginCalls).toEqual([
      {
        profile: "staging",
        url: "https://staging.example.test",
        tokenEnv: "STAGING_TOKEN",
      },
    ]);

    await authHarness.run(["auth", "logout", "--profile", "staging", "--json"]);
    expect(authHarness.calls.logoutCalls).toEqual(["staging"]);

    const jobsHarness = makeTestHarness(repo);
    await jobsHarness.run(["jobs", "drain", "--org", "org_jobs", "--json"]);
    expect(jobsHarness.calls.drainCalls).toEqual([
      {
        root: repo,
        profile: undefined,
        persona: "owner",
        tenantId: "org_jobs",
      },
    ]);

    const doctorHarness = makeTestHarness(repo);
    await doctorHarness.run(["dev", "doctor", "--json"]);
    const doctorOut = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Struct({ ok: Schema.Boolean, checks: Schema.Array(Schema.Struct({ id: Schema.String })) }),
      }),
      doctorHarness.stdout(),
    );
    expect(doctorOut.ok).toBe(true);
    expect(doctorOut.data.ok).toBe(true);
    expect(doctorOut.data.checks.some((c) => c.id === "postgres-manifest")).toBe(
      true,
    );

    // Structured JSON error when --profile is missing on auth login
    const errHarness = makeTestHarness(repo);
    await errHarness.run([
      "auth",
      "login",
      "--url",
      "https://staging.example.test",
      "--json",
    ]);
    const errOut = decodeOutput(
      Schema.Struct({ ok: Schema.Boolean, error: Schema.Struct({ code: Schema.String }) }),
      errHarness.stderr(),
    );
    expect(errOut.ok).toBe(false);
    expect(errOut.error.code).toBe("PROFILE_REQUIRED");
    expect(process.exitCode).toBe(1);
  });

  it("saves the choices of a project, and asks an agent for the ones that nobody made", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const Output = Schema.Struct({
      data: Schema.Struct({
        temporal: Schema.NullOr(Schema.Boolean),
        telemetry: Schema.Record(Schema.String, Schema.Struct({ mode: Schema.String })),
        steps: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    });
    const setup = async (...args: readonly string[]) => {
      const harness = makeTestHarness(repo);
      await harness.run(["setup", ...args, "--json"]);
      return harness.stdout()
        ? decodeOutput(Output, harness.stdout()).data
        : decodeOutput(
            Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
            harness.stderr(),
          ).error.message;
    };

    expect(await setup("status")).toEqual({ temporal: null, telemetry: {} });
    expect(await setup()).toContain("--temporal yes|no");
    expect(await setup("--temporal", "no")).toContain(
      "--observability console|local|off",
    );
    // A choice that is refused saves nothing, the valid one beside it neither.
    expect(
      await setup("--environment", "prod", "--temporal", "yes", "--observability", "console"),
    ).toContain("--observability gcp|off for prod");
    expect(await setup("status")).toEqual({ temporal: null, telemetry: {} });

    await setup("--temporal", "yes", "--observability", "console");
    // Temporal has been decided by now, so this asks for nothing.
    expect(await setup("--environment", "staging", "--observability", "gcp")).toEqual({
      temporal: true,
      telemetry: { local: { mode: "console" }, staging: { mode: "gcp" } },
      steps: expect.arrayContaining([
        expect.stringContaining("TEMPORAL_ENABLED=true"),
        expect.stringContaining("pnpm db:migrate staging"),
      ]),
    });
  });

  it("asks a person at a terminal", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const harness = makeTestHarness(repo, { keys: ["y", "down", "return"] });
    await harness.run(["setup"]);
    expect(harness.stderr()).toBe("");
    expect(harness.stdout()).toContain("Saved. What is left to do:\n1. Start Temporal");
    expect(harness.stdout()).toContain("docker compose up -d");
  });

  it("redacts Postgres URLs and libpq passwords in top-level CLI JSON and human error output", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const leakError = new CliCommandError({
      code: "DB_ERROR",
      message:
        "connect failed: postgresql://app:my@secret123@db.internal:5432/prod password='libpq-secret'",
    });

    const jsonHarness = makeTestHarness(repo, { executeError: leakError });
    await jsonHarness.run([
      "ops",
      "call",
      "createWorkspace",
      "--input",
      '{"name":"Alpha"}',
      "--org",
      "org_1",
      "--json",
    ]);
    expect(jsonHarness.stderr()).not.toContain("my@secret123");
    expect(jsonHarness.stderr()).not.toContain("libpq-secret");
    expect(jsonHarness.stderr()).toContain(
      "postgresql://app:***@db.internal:5432/prod",
    );
    expect(jsonHarness.stderr()).toContain("password=***");

    const humanHarness = makeTestHarness(repo, { executeError: leakError });
    await humanHarness.run([
      "ops",
      "call",
      "createWorkspace",
      "--input",
      '{"name":"Alpha"}',
      "--org",
      "org_1",
      "--human",
    ]);
    expect(humanHarness.stderr()).not.toContain("my@secret123");
    expect(humanHarness.stderr()).not.toContain("libpq-secret");
    expect(humanHarness.stderr()).toContain(
      "postgresql://app:***@db.internal:5432/prod",
    );
  });

  // A failing doctor exited 1 but printed {"ok": true, "data": {"ok": false}}, so a script or
  // agent reading the envelope's ok treated an unhealthy worktree as healthy.
  it("dev doctor --json reports ok:false in the envelope when a check fails", async () => {
    const repo = await makeTempGitRepo();
    await mkdir(join(repo, "state"), { recursive: true });
    await writeFile(join(repo, "state/worktree-postgres.json"), "not json");
    const harness = makeTestHarness(repo);
    await harness.run(["dev", "doctor", "--json"]);
    const out = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Struct({ ok: Schema.Boolean }),
      }),
      harness.stdout(),
    );
    expect(out.data.ok).toBe(false);
    expect(out.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
