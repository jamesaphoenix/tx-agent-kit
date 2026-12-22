import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Effect, Layer, Option, Schema, Stdio, Stream, Terminal } from "effect";
import { FetchHttpClient } from "effect/http";
import { NodeServices } from "@effect/platform-node";
import {
  LocalDoctor,
  LocalInfra,
  LocalSeed,
  LockError,
  ProcessSupervisor,
  WorktreeState,
  sharedPostgresContainerName,
  type LocalPersona,
  type ProcessSupervisorService,
  type WorktreeStateService,
} from "@tx-agent-kit/local-runtime";
import type {
  Capability,
  Operation,
} from "@tx-agent-kit/application";
import type { JsonValue } from "@tx-agent-kit/runtime";
import { env as testEnv } from "@tx-agent-kit/runtime/testing";
import { CliConfigLayer, runCliWithArgs } from "./cli";
import { CliCommandError } from "./errors";
import { CliExecution, type CliExecutionService } from "./execution";
import { CliOutputWriter } from "./output";
import {
  consumeDisposeTimedOut,
  disposeWithTimeout,
  orderSeedPersonas,
  seedLocalPersonas,
  type SeedApplication,
} from "./local";

interface RecordedCalls {
  seedCalls: Array<{ root: string; personas: readonly LocalPersona[] }>;
  discoverCalls: Array<{
    profile?: string | undefined;
    persona: string;
    tenantId?: string | undefined;
    workspaceId?: string | undefined;
  }>;
  executeCalls: Array<{
    operationId: string;
    input: Record<string, JsonValue | undefined>;
    profile?: string | undefined;
    persona: string;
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
    persona: string;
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
        return { completed: 2, nativePending: 0, sent: 1 };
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

  const basePlatform = Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
  );

  // Override repositoryRoot on WorktreeState so tests never depend on process.cwd().
  const WorktreeStateForRepo = Layer.effect(
    WorktreeState,
    Effect.gen(function* () {
      const real = yield* WorktreeState;
      return {
        ...real,
        repositoryRoot: () => Effect.succeed(repoRoot),
      };
    }),
  ).pipe(Layer.provide(WorktreeState.Live), Layer.provide(basePlatform));

  const coreLayer = Layer.mergeAll(
    WorktreeStateForRepo,
    ProcessSupervisor.Live,
  ).pipe(Layer.provideMerge(basePlatform));

  const infraAndSeed = Layer.mergeAll(
    LocalInfra.Live,
    LocalSeed.Live,
  ).pipe(Layer.provideMerge(coreLayer));

  const doctorLayer = LocalDoctor.Live.pipe(Layer.provideMerge(infraAndSeed));

  const stdioOverride =
    options.stdinText !== undefined
      ? Stdio.layerTest({
          stdin: Stream.make(new TextEncoder().encode(options.stdinText)),
        })
      : Layer.empty;

  const terminalOverride = Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(100),
      rows: Effect.succeed(30),
      size: Effect.die("unused"),
      readInput: Effect.die("unused"),
      readLine: Effect.die("unused"),
      display: (text) =>
        Effect.sync(() => {
          stdoutChunks.push(text);
        }),
    }),
  );

  const testLayer = Layer.mergeAll(
    doctorLayer,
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

/** Nothing exists yet, and each create returns its id. */
const seedOrganizations = (
  organizationId: string,
  workspaceId: string,
): SeedApplication["organizations"] => ({
  has: () => Effect.succeed(false),
  create: () => Effect.succeed({ id: organizationId }),
  listWorkspaces: () => Effect.succeed([]),
  createWorkspace: () => Effect.succeed({ id: workspaceId }),
  hasMember: () => Effect.succeed(false),
});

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
    expect(parsed.data).toMatchObject({
      mode: "local",
      running: false,
      postgresSchema: null,
      dbSchema: null,
      apiUrl: null,
      webUrl: null,
      devtoolsMcpPort: null,
      devtoolsMcpUrl: null,
      workers: [],
      services: [],
      ports: null,
      seeded: false,
    });
  });

  it("reports running services, ports, Postgres schema, URLs, and DevTools MCP endpoint in dev status", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);
    const id = "a".repeat(24);
    const token = "b".repeat(64);
    const pgPassword = "c".repeat(64);
    const schema = `wt_${id}`;
    const identity = await Effect.runPromise(
      Effect.gen(function* () {
        const state = yield* WorktreeState;
        return yield* state.repositoryIdentity(repo);
      }).pipe(
        Effect.provide(
          WorktreeState.Live.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    const container = sharedPostgresContainerName(identity.project);

    await mkdir(join(repo, "state/postgres"), { recursive: true });
    await writeFile(
      join(repo, "state/worktree.json"),
      JSON.stringify({
        version: 1,
        id,
        project: identity.project,
        root: identity.root,
        primary: identity.primary,
        prefix: `tx-${identity.project}-${id}`,
        schema,
        token,
        ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4774 },
      }) + "\n",
    );
    await writeFile(
      join(repo, "state/worktree-postgres.json"),
      JSON.stringify({
        version: 2,
        container,
        root: identity.root,
        schema,
        role: schema,
        urls: {
          CONTROL_DB: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/control_db`,
          SHARD_0: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_0`,
          SHARD_1: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_1`,
        },
      }) + "\n",
    );
    await writeFile(
      join(repo, "state/runtime.json"),
      JSON.stringify({
        version: 1,
        root: identity.root,
        pid: process.pid,
        worktreeId: id,
        api: "http://127.0.0.1:4000",
        web: "http://localhost:3310",
        apiUrl: "http://127.0.0.1:4000",
        webUrl: "http://localhost:3310",
        startedAt: "2026-12-19T13:00:00.000Z",
        devtoolsMcpPort: 4774,
        devtoolsMcpUrl: "http://127.0.0.1:4774/mcp",
        dbSchema: schema,
        postgresUrls: {
          CONTROL_DB: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/control_db`,
          SHARD_0: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_0`,
          SHARD_1: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_1`,
        },
        workers: ["api", "worker"],
      }) + "\n",
    );

    const jsonHarness = makeTestHarness(repo);
    await jsonHarness.run(["dev", "status", "--json"]);
    const rawJsonOut = jsonHarness.stdout();
    expect(rawJsonOut).not.toContain(pgPassword);

    const parsed = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Struct({
          running: Schema.Boolean,
          postgresSchema: Schema.String,
          dbSchema: Schema.String,
          postgresUrls: Schema.Json,
          apiUrl: Schema.String,
          webUrl: Schema.String,
          devtoolsMcpPort: Schema.Number,
          devtoolsMcpUrl: Schema.String,
          ports: Schema.Json,
          services: Schema.Json,
        }),
      }),
      rawJsonOut,
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.data.running).toBe(true);
    expect(parsed.data.postgresSchema).toBe(schema);
    expect(parsed.data.dbSchema).toBe(schema);
    expect(parsed.data.postgresUrls).toEqual({
      CONTROL_DB: `postgres://${schema}:***@127.0.0.1:55432/control_db`,
      SHARD_0: `postgres://${schema}:***@127.0.0.1:55432/shard_0`,
      SHARD_1: `postgres://${schema}:***@127.0.0.1:55432/shard_1`,
    });
    expect(parsed.data.apiUrl).toBe("http://127.0.0.1:4000");
    expect(parsed.data.webUrl).toBe("http://localhost:3310");
    expect(parsed.data.devtoolsMcpPort).toBe(4774);
    expect(parsed.data.devtoolsMcpUrl).toBe("http://127.0.0.1:4774/mcp");
    expect(parsed.data.ports).toEqual({
      api: 4000,
      web: 3310,
      dispatcher: 14311,
      devtoolsMcp: 4774,
    });
    expect(parsed.data.services).toEqual([
      { name: "api", kind: "api", running: true, url: "http://127.0.0.1:4000" },
      { name: "worker", kind: "worker", running: true, url: null },
      { name: "web", kind: "web", running: true, url: "http://localhost:3310" },
      {
        name: "devtools-mcp",
        kind: "mcp",
        running: true,
        url: "http://127.0.0.1:4774/mcp",
      },
    ]);

    const doctorHarness = makeTestHarness(repo);
    await doctorHarness.run(["dev", "doctor", "--json"]);
    expect(doctorHarness.stdout()).not.toContain(pgPassword);

    const humanHarness = makeTestHarness(repo);
    await humanHarness.run(["dev", "status", "--human"]);
    expect(humanHarness.stdout()).toContain("Status:          running");
    expect(humanHarness.stdout()).toContain(
      "DevTools MCP:    http://127.0.0.1:4774/mcp",
    );
    expect(humanHarness.stdout()).toContain(`Postgres Schema: ${schema}`);
  });

  it("seeds explicitly only via dev seed and supports --all", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const single = makeTestHarness(repo);
    await single.run(["dev", "seed", "--json"]);
    expect(single.calls.seedCalls).toEqual([{ root: repo, personas: ["owner"] }]);
    const singleOut = decodeOutput(
      Schema.Struct({ ok: Schema.Boolean, data: Schema.Struct({ organization: Schema.String }) }),
      single.stdout(),
    );
    expect(singleOut.ok).toBe(true);
    expect(singleOut.data.organization).toBe("org_seeded");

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

  it("handles auth login/logout, jobs drain, setup status, dev doctor, and structured errors", async () => {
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

    const setupHarness = makeTestHarness(repo);
    await setupHarness.run(["setup", "status", "--json"]);
    const setupOut = decodeOutput(
      Schema.Struct({
        ok: Schema.Boolean,
        data: Schema.Struct({
          missing: Schema.Array(Schema.String),
          database: Schema.String,
        }),
      }),
      setupHarness.stdout(),
    );
    expect(setupOut.ok).toBe(true);
    expect(setupOut.data.database).toBe("postgres");
    expect(setupOut.data.missing).toEqual(["temporal"]);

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

  it("bounds hung local runtime dispose() via TX_CLI_SHUTDOWN_TIMEOUT_MS", async () => {
    const prevCli = process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS;
    const prevLocal = process.env.TX_LOCAL_SHUTDOWN_TIMEOUT_MS;
    delete process.env.TX_LOCAL_SHUTDOWN_TIMEOUT_MS;
    process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS = "40";
    try {
      const start = Date.now();
      let called = false;
      await Effect.runPromise(
        Effect.scoped(
          Effect.acquireRelease(
            Effect.succeed("runtime"),
            () =>
              disposeWithTimeout(() => {
                called = true;
                return new Promise<void>(() => {});
              }),
          ),
        ),
      );
      const elapsed = Date.now() - start;
      expect(called).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(30);
      expect(elapsed).toBeLessThan(1500);
      expect(consumeDisposeTimedOut()).toBe(true);
      expect(consumeDisposeTimedOut()).toBe(false);
    } finally {
      if (prevCli === undefined) delete process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS;
      else process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS = prevCli;
      if (prevLocal === undefined)
        delete process.env.TX_LOCAL_SHUTDOWN_TIMEOUT_MS;
      else process.env.TX_LOCAL_SHUTDOWN_TIMEOUT_MS = prevLocal;
    }
  });

  it("always sorts owner first in orderSeedPersonas and seeds cleanly while pnpm dev is running", async () => {
    expect(orderSeedPersonas(["member", "owner", "admin"])).toEqual([
      "owner",
      "member",
      "admin",
    ]);
    expect(orderSeedPersonas(["admin"])).toEqual(["owner", "admin"]);

    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const identity = await Effect.runPromise(
      Effect.gen(function* () {
        const state = yield* WorktreeState;
        return yield* state.repositoryIdentity(repo);
      }).pipe(
        Effect.provide(
          WorktreeState.Live.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    const id = "b".repeat(24);
    const schema = `wt_${id}`;
    const token = "c".repeat(64);
    const pgPassword = "d".repeat(64);
    const container = sharedPostgresContainerName(identity.project);

    const healthServer = createServer((req, res) => {
      if (req.url === "/api/health") {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-tx-worktree": id,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolveListen) => {
      healthServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const addr = healthServer.address();
    const apiPort = typeof addr === "object" && addr ? addr.port : 4000;

    try {
      await mkdir(join(repo, "state/postgres"), { recursive: true });
      await writeFile(
        join(repo, "state/worktree.json"),
        JSON.stringify({
          version: 1,
          id,
          project: identity.project,
          root: identity.root,
          primary: identity.primary,
          prefix: `tx-${identity.project}-${id}`,
          schema,
          token,
          ports: { api: apiPort, web: 3310, dispatcher: 14311, devtoolsMcp: 4774 },
        }) + "\n",
      );
      await writeFile(
        join(repo, "state/worktree-postgres.json"),
        JSON.stringify({
          version: 2,
          container,
          root: identity.root,
          schema,
          role: schema,
          urls: {
            CONTROL_DB: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/control_db`,
            SHARD_0: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_0`,
            SHARD_1: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_1`,
          },
        }) + "\n",
      );
      await writeFile(
        join(repo, "state/runtime.json"),
        JSON.stringify({
          version: 1,
          root: identity.root,
          pid: process.pid,
          worktreeId: id,
          api: `http://127.0.0.1:${apiPort}`,
          web: "http://localhost:3310",
          apiUrl: `http://127.0.0.1:${apiPort}`,
          webUrl: "http://localhost:3310",
          workers: ["api", "worker"],
        }) + "\n",
      );

      const signedUpEmails: string[] = [];
      let disposed = false;
      const usersByEmail = new Map<string, { id: string; token: string }>();

      const fakeApp: SeedApplication = {
        auth: {
          api: {
            signInEmail: async ({ body }) => {
              const found = usersByEmail.get(body.email);
              if (!found) {
                return Promise.reject(new Error("User not found"));
              }
              return { token: found.token, user: { id: found.id } };
            },
            signUpEmail: async ({ body }) => {
              signedUpEmails.push(body.email);
              const created = {
                id: `user_${signedUpEmails.length}`,
                token: `tok_${signedUpEmails.length}`,
              };
              usersByEmail.set(body.email, created);
              return { token: created.token, user: { id: created.id } };
            },
            addMember: async () => ({ ok: true }),
            addTeamMember: async () => ({ ok: true }),
          },
        },
        organizations: seedOrganizations("org_live", "ws_live"),
        seedLocalCredits: (tenantId: string) =>
          Effect.succeed({
            account: {
              tenantId,
              balance: 1000,
              frozen: false,
              spendCap: null,
              createdAt: 0,
            },
            eventId: "evt_seed",
          }),
      };

      const basePlatform = Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
      );
      const coreLayer = Layer.mergeAll(
        WorktreeState.Live,
        ProcessSupervisor.Live,
      ).pipe(Layer.provideMerge(basePlatform));
      const fullLayer = Layer.mergeAll(LocalInfra.Live, LocalSeed.Live).pipe(
        Layer.provideMerge(coreLayer),
      );

      // Even with an active pnpm dev runtime and unseeded personas passed out of order,
      // seedLocalPersonas must seed owner BEFORE admin without throwing PERSONA_NOT_SEEDED.
      const outcomes = await Effect.runPromise(
        seedLocalPersonas(repo, ["admin", "owner"], {
          openEnv: () => ({
            env: testEnv,
            dispose: async () => {
              disposed = true;
            },
          }),
          createApp: () => fakeApp,
        }).pipe(Effect.provide(fullLayer)),
      );

      expect(disposed).toBe(true);
      expect(signedUpEmails).toEqual([
        "owner@local.example.test",
        "admin@local.example.test",
      ]);
      expect(outcomes.map((o) => o.persona)).toEqual(["owner", "admin"]);
      expect(outcomes[0]?.organization).toBe("org_live");
      expect(outcomes[1]?.organization).toBe("org_live");
    } finally {
      await new Promise<void>((resolveClose) => {
        healthServer.close(() => resolveClose());
      });
    }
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

  it("switches cleanly to the state/seed lock when state lock fails with ELOCKED because pnpm dev became active", async () => {
    const repo = await makeTempGitRepo();
    tempDirs.push(repo);

    const identity = await Effect.runPromise(
      Effect.gen(function* () {
        const state = yield* WorktreeState;
        return yield* state.repositoryIdentity(repo);
      }).pipe(
        Effect.provide(
          WorktreeState.Live.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    const id = "e".repeat(24);
    const schema = `wt_${id}`;
    const token = "f".repeat(64);
    const pgPassword = "a".repeat(64);
    const container = sharedPostgresContainerName(identity.project);

    const healthServer = createServer((req, res) => {
      if (req.url === "/api/health") {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-tx-worktree": id,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolveListen) => {
      healthServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const addr = healthServer.address();
    const apiPort = typeof addr === "object" && addr ? addr.port : 4000;

    try {
      await mkdir(join(repo, "state/postgres"), { recursive: true });
      await writeFile(
        join(repo, "state/worktree.json"),
        JSON.stringify({
          version: 1,
          id,
          project: identity.project,
          root: identity.root,
          primary: identity.primary,
          prefix: `tx-${identity.project}-${id}`,
          schema,
          token,
          ports: { api: apiPort, web: 3310, dispatcher: 14311, devtoolsMcp: 4774 },
        }) + "\n",
      );
      await writeFile(
        join(repo, "state/worktree-postgres.json"),
        JSON.stringify({
          version: 2,
          container,
          root: identity.root,
          schema,
          role: schema,
          urls: {
            CONTROL_DB: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/control_db`,
            SHARD_0: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_0`,
            SHARD_1: `postgres://${schema}:${pgPassword}@127.0.0.1:55432/shard_1`,
          },
        }) + "\n",
      );

      const lockAttempts: string[] = [];
      let runtimeReads = 0;

      const basePlatform = Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
      );

      const stateWithRace = Layer.effect(
        WorktreeState,
        Effect.gen(function* () {
          const real = yield* WorktreeState;
          const wrapped: WorktreeStateService = {
            ...real,
            readActiveRuntime: () =>
              Effect.sync(() => {
                runtimeReads += 1;
                if (runtimeReads === 1) {
                  return Option.none();
                }
                return Option.some({
                  version: 1 as const,
                  root: identity.root,
                  pid: process.pid,
                  worktreeId: id,
                  api: `http://127.0.0.1:${apiPort}`,
                  web: "http://localhost:3310",
                  apiUrl: `http://127.0.0.1:${apiPort}`,
                  webUrl: "http://localhost:3310",
                });
              }),
          };
          return wrapped;
        }),
      ).pipe(Layer.provide(WorktreeState.Live), Layer.provide(basePlatform));

      const processWithContention = Layer.effect(
        ProcessSupervisor,
        Effect.gen(function* () {
          const real = yield* ProcessSupervisor;
          const wrapped: ProcessSupervisorService = {
            ...real,
            acquireDirectoryLock: (dir, opts) => {
              const rel = dir.slice(repo.length + 1);
              lockAttempts.push(rel);
              if (rel === "state") {
                return Effect.fail(
                  new LockError({
                    target: dir,
                    code: "ELOCKED",
                    message: "Lock held by pnpm dev",
                  }),
                );
              }
              return real.acquireDirectoryLock(dir, opts);
            },
          };
          return wrapped;
        }),
      ).pipe(Layer.provide(ProcessSupervisor.Live), Layer.provide(basePlatform));

      const coreLayer = Layer.mergeAll(
        stateWithRace,
        processWithContention,
      ).pipe(Layer.provideMerge(basePlatform));
      const fullLayer = Layer.mergeAll(LocalInfra.Live, LocalSeed.Live).pipe(
        Layer.provideMerge(coreLayer),
      );

      const fakeApp: SeedApplication = {
        auth: {
          api: {
            signInEmail: async () => Promise.reject(new Error("Not found")),
            signUpEmail: async () => ({
              token: "tok_race",
              user: { id: "user_race" },
            }),
            addMember: async () => ({ ok: true }),
            addTeamMember: async () => ({ ok: true }),
          },
        },
        organizations: seedOrganizations("org_race", "ws_race"),
        seedLocalCredits: (tenantId: string) =>
          Effect.succeed({
            account: {
              tenantId,
              balance: 1000,
              frozen: false,
              spendCap: null,
              createdAt: 0,
            },
            eventId: "evt_race",
          }),
      };

      const outcomes = await Effect.runPromise(
        seedLocalPersonas(repo, ["owner"], {
          openEnv: () => ({
            env: testEnv,
            dispose: async () => {},
          }),
          createApp: () => fakeApp,
        }).pipe(Effect.provide(fullLayer)),
      );

      expect(lockAttempts).toEqual(["state", "state/seed"]);
      expect(runtimeReads).toBe(2);
      expect(outcomes[0]?.organization).toBe("org_race");
    } finally {
      await new Promise<void>((resolveClose) => {
        healthServer.close(() => resolveClose());
      });
    }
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
