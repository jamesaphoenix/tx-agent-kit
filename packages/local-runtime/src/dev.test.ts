import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Option } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  DevRuntime,
  LocalDatabase,
  LocalInfra,
  LocalSeed,
  LockError,
  ProcessSupervisor,
  ProjectChoices,
  WorktreeState,
  type DevelopmentRuntime,
  type WorktreeContext,
} from "./index";

const root = "/nowhere/checkout";
const id = "a".repeat(24);
const context: WorktreeContext = {
  version: 1,
  id,
  project: "project",
  root,
  primary: root,
  schema: `wt_${id}`,
  token: "b".repeat(64),
  ports: { api: 4000, web: 3310, devtoolsMcp: 4789 },
};
const url = (database: string) => `postgres://wt:secret@127.0.0.1:55432/${database}`;

/** Runs `pnpm dev` with everything outside it replaced, and says what it did in which order. */
const startDev = async (options: {
  /** How a process ends by itself. The others keep running. */
  readonly exits?: Readonly<Record<string, Effect.Effect<number>>>;
  readonly apiReady?: Effect.Effect<void>;
  /** What another one in this checkout holds: its lock, and once it is ready its record. */
  readonly other?: "starting" | "ready";
}) => {
  const events: string[] = [];
  const environments: Record<string, Readonly<Record<string, string>>> = {};
  const saved: DevelopmentRuntime[] = [];
  const print = vi.spyOn(console, "log").mockReturnValue(undefined);
  const happens = (event: string) => Effect.sync(() => void events.push(event));
  const services = Layer.mergeAll(
    Layer.mock(ProjectChoices, {
      read: () => Effect.succeed({ temporal: true, telemetry: {} }),
    }),
    Layer.mock(WorktreeState, {
      readActiveRuntime: () =>
        Effect.succeed(
          options.other === "ready"
            ? Option.some({ root, pid: 1, startedAt: "", services: [] })
            : Option.none(),
        ),
      writeActiveRuntime: (_root, runtime) =>
        Effect.andThen(
          happens("save runtime.json"),
          Effect.sync(() => void saved.push(runtime)),
        ),
      removeActiveRuntime: () => happens("remove runtime.json"),
    }),
    Layer.mock(LocalInfra, {
      ensureWorktreeContext: () => Effect.succeed(context),
      waitForLocalEndpoint: (endpoint, worktreeId) =>
        Effect.andThen(
          happens(`wait for ${endpoint} of ${worktreeId}`),
          options.apiReady ?? Effect.void,
        ),
    }),
    Layer.mock(LocalDatabase, {
      databaseUrls: () =>
        Effect.as(happens("read the database addresses"), {
          CONTROL_DB: url("control_db"),
          SHARD_0: url("shard_0"),
          SHARD_1: url("shard_1"),
        }),
    }),
    Layer.mock(LocalSeed, {
      ensureAuthSecret: () => Effect.succeed("auth-secret"),
    }),
    Layer.mock(ProcessSupervisor, {
      acquireDirectoryLock: (directory) =>
        options.other === "starting"
          ? Effect.fail(
              new LockError({ target: directory, code: "ELOCKED", message: "It is held" }),
            )
          : happens(`lock ${directory.slice(root.length + 1)}`),
      runCommand: (program, args) => happens(`run ${program} ${args.join(" ")}`),
      spawnSupervised: (label, _program, _args, { env = {} } = {}) =>
        Effect.as(happens(`start ${label}`), {
          label,
          pid: 1,
          waitExit: options.exits?.[label] ?? Effect.never,
        }).pipe(Effect.tap(() => Effect.sync(() => void (environments[label] = env)))),
    }),
    NodeServices.layer,
  );
  const failure = await Effect.runPromise(
    DevRuntime.use((dev) => dev.startDevRuntime({ root })).pipe(
      Effect.match({ onSuccess: () => undefined, onFailure: (error) => error }),
      Effect.timeout("5 seconds"),
      Effect.provide(DevRuntime.Live.pipe(Layer.provide(services))),
    ),
  );
  return { events, environments, saved, failure, printed: print.mock.calls.flat().join("\n") };
};

describe("pnpm dev", () => {
  it("seeds and builds before it starts anything, and is ready once the API answers", async () => {
    const { events, environments, saved, failure, printed } = await startDev({
      exits: { web: Effect.as(Effect.sleep("20 millis"), 0) },
    });
    expect(failure).toBeUndefined();
    expect(printed).toContain("http://localhost:3310");
    expect(printed).toContain("Sign in with the email and password in state/postgres/owner-context.json");
    expect(events).toEqual([
      "lock state/dev",
      "remove runtime.json",
      "run pnpm --silent cli dev seed --all",
      "read the database addresses",
      "run pnpm build",
      "start api",
      "start worker",
      "start web",
      `wait for http://127.0.0.1:4000 of ${id}`,
      "save runtime.json",
      "remove runtime.json",
    ]);
    expect(saved).toEqual([
      {
        root,
        pid: process.pid,
        startedAt: expect.any(String),
        services: ["api", "worker", "web"],
      },
    ]);
    expect(environments.worker).toEqual(environments.api);
    expect(environments.api).toMatchObject({
      ENVIRONMENT: "local",
      APP_URL: "http://localhost:3310",
      AUTH_SECRET: "auth-secret",
      WORKTREE_ID: id,
      PORT: "4000",
      POSTGRES_CONTROL_DB_URL: url("control_db"),
      POSTGRES_SHARD_0_URL: url("shard_0"),
      POSTGRES_SHARD_1_URL: url("shard_1"),
      TEMPORAL_ENABLED: "true",
    });
    // The web app gets no address with a password in it.
    expect(environments.web).toEqual({
      API_URL: "http://127.0.0.1:4000",
      EFFECT_UI_DEVTOOLS_PORT: "4789",
    });
  });

  // Asking for the lock takes it away from one that is paused, which then has to stop.
  it("does nothing while another one runs in this checkout, and leaves its lock alone", async () => {
    const starting = await startDev({ other: "starting" });
    expect(starting.failure).toMatchObject({ _tag: "LockError", code: "ELOCKED" });
    expect(starting.events).toEqual([]);
    const ready = await startDev({ other: "ready" });
    expect(ready.failure).toMatchObject({ code: "ALREADY_RUNNING" });
    expect(ready.events).toEqual([]);
  });

  it.each(["api", "worker", "web"])(
    "stops at once when the %s process ends before the API answers",
    async (label) => {
      const { failure, saved } = await startDev({
        exits: { [label]: Effect.succeed(2) },
        apiReady: Effect.never,
      });
      expect(failure).toMatchObject({
        _tag: "ProcessFailedError",
        program: label,
        exitCode: 2,
      });
      expect(saved).toEqual([]);
    },
  );
});
