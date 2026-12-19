import { describe, expect, it } from "vitest";
import {
  backoffDelayMs,
  exitAfterCleanup,
  exitBackstop,
  exitCodeOfStartup,
  failureAttributes,
  isTransientTemporalError,
  retryStartup,
  sleepUnlessAborted,
  StartupAborted,
  superviseWorker,
  TEMPORAL_STARTUP_RETRY,
  type NativeLog,
} from "./resilience";

type LogLine = {
  severity: "INFO" | "WARN" | "ERROR";
  message: string;
  attributes: Record<string, string | number | boolean>;
};
const recorder = () => {
  const lines: LogLine[] = [];
  const log: NativeLog = (severity, message, attributes) => {
    lines.push({ severity, message, attributes });
  };
  return { lines, log };
};
/** A fake clock whose sleeps advance time instantly. */
const fakeClock = (startMs = 0) => {
  let nowMs = startMs;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => nowMs,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      nowMs += ms;
    },
  };
};
const unavailable = () =>
  Object.assign(new Error("14 UNAVAILABLE: no usable database connection"), {
    code: 14,
  });

describe("backoffDelayMs", () => {
  const policy = {
    initialDelayMs: 1000,
    maxDelayMs: 30_000,
    multiplier: 2,
    jitterRatio: 0.2,
  };
  it("grows exponentially from the initial delay and is capped", () => {
    const noJitter = () => 0;
    expect(
      [1, 2, 3, 4, 5, 6, 7, 20].map((attempt) =>
        backoffDelayMs(policy, attempt, noJitter),
      ),
    ).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });
  it("removes at most the jitter ratio so recovering hosts do not retry in lockstep", () => {
    expect(backoffDelayMs(policy, 6, () => 1)).toBe(24_000);
    expect(backoffDelayMs(policy, 6, () => 0.5)).toBe(27_000);
  });
  it("uses a 1s..30s jittered policy on a 30 minute startup budget", () => {
    expect(TEMPORAL_STARTUP_RETRY).toEqual({
      policy: {
        initialDelayMs: 1000,
        maxDelayMs: 30_000,
        multiplier: 2,
        jitterRatio: 0.2,
      },
      escalateAfterMs: 5 * 60_000,
      maxElapsedMs: 30 * 60_000,
    });
  });
});

describe("retryStartup", () => {
  it("waits out a Temporal outage in-process and reports recovery", async () => {
    const clock = fakeClock();
    const { lines, log } = recorder();
    let calls = 0;
    const result = await retryStartup(
      async () => {
        calls += 1;
        if (calls < 4) throw unavailable();
        return "connected";
      },
      {
        operation: "temporal.connect",
        startedAtMs: clock.now(),
        log,
        now: clock.now,
        sleep: clock.sleep,
        random: () => 0,
      },
    );
    expect(result).toBe("connected");
    expect(clock.sleeps).toEqual([1000, 2000, 4000]);
    expect(lines.map((line) => line.severity)).toEqual([
      "WARN",
      "WARN",
      "WARN",
      "INFO",
    ]);
    expect(lines[0].attributes).toMatchObject({
      operation: "temporal.connect",
      attempt: 1,
      nextDelayMs: 1000,
      errorName: "Error",
      grpcCode: 14,
      transient: true,
    });
    expect(lines[3].attributes).toMatchObject({ attempts: 4 });
  });

  it("escalates to error level once the outage outlasts the warning window", async () => {
    const clock = fakeClock();
    const { lines, log } = recorder();
    await expect(
      retryStartup(
        async () => {
          throw unavailable();
        },
        {
          operation: "temporal.connect",
          startedAtMs: clock.now(),
          log,
          now: clock.now,
          sleep: clock.sleep,
          random: () => 0,
        },
      ),
    ).rejects.toThrow("UNAVAILABLE");
    const firstError = lines.findIndex((line) => line.severity === "ERROR");
    expect(firstError).toBeGreaterThan(0);
    expect(
      lines.slice(0, firstError).every((line) => line.severity === "WARN"),
    ).toBe(true);
    expect(lines[firstError].attributes.elapsedMs).toBeGreaterThanOrEqual(
      5 * 60_000,
    );
  });

  it("gives up with the last error before the 30 minute budget is exceeded, so the restart policy takes over", async () => {
    const clock = fakeClock();
    const { lines, log } = recorder();
    const failure = unavailable();
    await expect(
      retryStartup(
        async () => {
          throw failure;
        },
        {
          operation: "temporal.connect",
          startedAtMs: clock.now(),
          log,
          now: clock.now,
          sleep: clock.sleep,
          random: () => 0,
        },
      ),
    ).rejects.toBe(failure);
    expect(clock.now()).toBeLessThanOrEqual(30 * 60_000);
    expect(clock.now()).toBeGreaterThan(29 * 60_000);
    expect(lines.at(-1)).toMatchObject({
      severity: "ERROR",
      message: "Temporal startup is still failing; giving up",
    });
  });

  it("shares one budget across sequential startup steps", async () => {
    const clock = fakeClock(10 * 60_000);
    const { log } = recorder();
    await expect(
      retryStartup(
        async () => {
          throw unavailable();
        },
        {
          operation: "temporal.worker.create",
          startedAtMs: 0,
          log,
          now: clock.now,
          sleep: clock.sleep,
          random: () => 0,
        },
      ),
    ).rejects.toThrow();
    expect(clock.now()).toBeLessThanOrEqual(30 * 60_000);
    expect(clock.now() - 10 * 60_000).toBeLessThan(20 * 60_000);
  });

  it("does not retry errors that retrying cannot fix", async () => {
    const clock = fakeClock();
    const { lines, log } = recorder();
    const bug = new Error("Workflow bundle failed to compile");
    await expect(
      retryStartup(
        async () => {
          throw bug;
        },
        {
          operation: "temporal.worker.create",
          startedAtMs: clock.now(),
          isRetryable: isTransientTemporalError,
          log,
          now: clock.now,
          sleep: clock.sleep,
        },
      ),
    ).rejects.toBe(bug);
    expect(clock.sleeps).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      severity: "ERROR",
      message: "Temporal startup failed with an error retrying cannot fix",
    });
  });

  it("stops promptly when a shutdown is requested mid-wait", async () => {
    const { log } = recorder();
    const controller = new AbortController();
    const pending = retryStartup(
      async () => {
        throw unavailable();
      },
      {
        operation: "temporal.connect",
        startedAtMs: Date.now(),
        signal: controller.signal,
        log,
        random: () => 0,
      },
    );
    setTimeout(() => controller.abort(), 20);
    const started = Date.now();
    await expect(pending).rejects.toBeInstanceOf(StartupAborted);
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("does not start an attempt after shutdown was requested", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await expect(
      retryStartup(
        async () => {
          calls += 1;
        },
        {
          operation: "temporal.connect",
          startedAtMs: Date.now(),
          signal: controller.signal,
          log: recorder().log,
        },
      ),
    ).rejects.toBeInstanceOf(StartupAborted);
    expect(calls).toBe(0);
  });
});

describe("sleepUnlessAborted", () => {
  it("resolves after the delay and rejects immediately when already aborted", async () => {
    await expect(sleepUnlessAborted(1)).resolves.toBeUndefined();
    const controller = new AbortController();
    controller.abort();
    await expect(
      sleepUnlessAborted(10_000, controller.signal),
    ).rejects.toBeInstanceOf(StartupAborted);
  });
});

describe("isTransientTemporalError", () => {
  it("treats unavailable, overloaded and unreachable Temporal as transient", () => {
    const transport = new Error("namespace could not be described");
    transport.name = "TransportError";
    expect(isTransientTemporalError(transport)).toBe(true);
    for (const code of [4, 8, 14])
      expect(
        isTransientTemporalError(Object.assign(new Error("rpc"), { code })),
      ).toBe(true);
    for (const message of [
      "Namespace default could not be described",
      "no usable database connection found",
      "4 DEADLINE_EXCEEDED: Deadline exceeded",
      "connect ECONNREFUSED 127.0.0.1:7233",
      "getaddrinfo ENOTFOUND temporal",
      "Failed to connect before the deadline",
    ])
      expect(isTransientTemporalError(new Error(message))).toBe(true);
    expect(
      isTransientTemporalError(
        new Error("Worker failed", { cause: unavailable() }),
      ),
    ).toBe(true);
  });
  it("treats bugs and non-errors as permanent", () => {
    expect(
      isTransientTemporalError(new Error("Cannot find module './workflows'")),
    ).toBe(false);
    expect(
      isTransientTemporalError(
        Object.assign(new Error("rpc"), { code: 5 /* NOT_FOUND */ }),
      ),
    ).toBe(false);
    expect(isTransientTemporalError("UNAVAILABLE")).toBe(false);
    expect(isTransientTemporalError(undefined)).toBe(false);
  });
});

describe("failureAttributes", () => {
  it("keeps bounded identity and drops exception messages and causes", () => {
    const secret = "private-connection-sentinel";
    const attributes = failureAttributes(
      Object.assign(new Error(`UNAVAILABLE api-key=${secret}`), {
        code: 14,
        cause: new Error(secret),
      }),
    );
    expect(attributes).toEqual({
      errorName: "Error",
      grpcCode: 14,
      transient: true,
    });
    expect(JSON.stringify(attributes)).not.toContain(secret);
    expect(failureAttributes("thrown string")).toEqual({
      errorName: "NonError",
      transient: false,
    });
  });
});

describe("superviseWorker", () => {
  it("exits non-zero when the run loop fails on its own (namespace describe failure)", async () => {
    const { lines, log } = recorder();
    const code = await superviseWorker({
      run: Promise.reject(unavailable()),
      shutdownRequested: () => false,
      taskQueue: "proj-rendering",
      log,
    });
    expect(code).toBe(1);
    expect(lines).toEqual([
      {
        severity: "ERROR",
        message:
          "Temporal worker stopped without a requested shutdown; exiting for restart",
        attributes: {
          taskQueue: "proj-rendering",
          outcome: "failed",
          errorName: "Error",
          grpcCode: 14,
          transient: true,
        },
      },
    ]);
  });
  it("exits non-zero when the run loop ends cleanly but nobody asked it to", async () => {
    const { lines, log } = recorder();
    expect(
      await superviseWorker({
        run: Promise.resolve(),
        shutdownRequested: () => false,
        taskQueue: "proj-rendering",
        log,
      }),
    ).toBe(1);
    expect(lines[0].attributes).toEqual({
      taskQueue: "proj-rendering",
      outcome: "stopped",
    });
  });
  it("exits zero only after a requested shutdown that stopped cleanly", async () => {
    const { lines, log } = recorder();
    expect(
      await superviseWorker({
        run: Promise.resolve(),
        shutdownRequested: () => true,
        taskQueue: "proj-agent-runtime",
        log,
      }),
    ).toBe(0);
    expect(lines).toEqual([]);
    expect(
      await superviseWorker({
        run: Promise.reject(new Error("drain failed")),
        shutdownRequested: () => true,
        taskQueue: "proj-agent-runtime",
        log,
      }),
    ).toBe(1);
    expect(lines[0]).toMatchObject({
      severity: "ERROR",
      message: "Temporal worker failed during shutdown",
    });
  });
});

describe("exitBackstop", () => {
  it("arms once and forces a non-zero exit if draining or cleanup hangs", () => {
    const { lines, log } = recorder();
    const exits: number[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const arm = exitBackstop({
      exit: (code) => exits.push(code),
      log,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
      },
    });
    arm();
    arm();
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(60_000);
    expect(exits).toEqual([]);
    timers[0].fn();
    expect(exits).toEqual([1]);
    expect(lines[0]).toMatchObject({
      severity: "ERROR",
      message: "Native process did not exit after shutdown; forcing exit",
      attributes: { backstopMs: 60_000 },
    });
  });
});

/** The 22 Nov 2026 product incident: Temporal answered, its database did not. */
const namespaceUndescribable = () =>
  Object.assign(
    new Error(
      'Namespace prod was not found or otherwise could not be described: Status { code: Unavailable, message: "GetNamespace operation failed. Error no usable database connection found" }',
    ),
    { name: "TransportError" },
  );

/** Records the order cleanup, backstop and exit happen in. */
const lifecycle = () => {
  const events: string[] = [];
  const exits: number[] = [];
  return {
    events,
    exits,
    armBackstop: () => {
      events.push("backstop armed");
    },
    exit: (code: 0 | 1) => {
      events.push(`exit ${code}`);
      exits.push(code);
    },
    step: (name: string, run: () => Promise<void> = async () => undefined) => ({
      name,
      run: async () => {
        events.push(`${name} started`);
        await run();
        events.push(`${name} finished`);
      },
    }),
  };
};

describe("exitCodeOfStartup", () => {
  it("is 1 when startup fails, logging the failure for the restart policy", async () => {
    const { lines, log } = recorder();
    const code = await exitCodeOfStartup(
      () => Promise.reject(namespaceUndescribable()),
      { log, attributes: { taskQueue: "proj-rendering" } },
    );
    expect(code).toBe(1);
    expect(lines).toEqual([
      {
        severity: "ERROR",
        message: "Native startup failed; exiting for restart",
        attributes: {
          taskQueue: "proj-rendering",
          errorName: "TransportError",
          transient: true,
        },
      },
    ]);
  });
  it("is 0 when a shutdown request aborted startup, and passes a supervised code through", async () => {
    const { lines, log } = recorder();
    expect(
      await exitCodeOfStartup(() => Promise.reject(new StartupAborted()), {
        log,
      }),
    ).toBe(0);
    expect(await exitCodeOfStartup(async () => 1, { log })).toBe(1);
    expect(await exitCodeOfStartup(async () => 0, { log })).toBe(0);
    expect(lines).toEqual([]);
  });
});

describe("exitAfterCleanup", () => {
  it("ends the process non-zero after a fatal startup failure, once cleanup and the flush finished", async () => {
    const { log } = recorder();
    const process_ = lifecycle();
    const exitCode = await exitCodeOfStartup(
      () => Promise.reject(namespaceUndescribable()),
      { log },
    );

    await exitAfterCleanup({
      exitCode,
      armBackstop: process_.armBackstop,
      exit: process_.exit,
      log,
      steps: [
        process_.step("connection.close"),
        { ...process_.step("telemetry.shutdown"), flush: true },
        process_.step("ownership.release"),
      ],
    });

    expect(process_.events).toEqual([
      "backstop armed",
      "connection.close started",
      "connection.close finished",
      "telemetry.shutdown started",
      "telemetry.shutdown finished",
      "ownership.release started",
      "ownership.release finished",
      "exit 1",
    ]);
  });
  it("still exits, with the run's code, when the flush never settles", async () => {
    const { lines, log } = recorder();
    const process_ = lifecycle();

    // Resolving at all proves a hung flush cannot hold the process open.
    await exitAfterCleanup({
      exitCode: 0,
      armBackstop: process_.armBackstop,
      exit: process_.exit,
      log,
      flushTimeoutMs: 10,
      steps: [
        {
          ...process_.step("telemetry.shutdown", () => new Promise(() => {})),
          flush: true,
        },
        process_.step("ownership.release"),
      ],
    });

    expect(process_.exits).toEqual([0]);
    expect(process_.events).toContain("ownership.release finished");
    expect(lines).toEqual([
      {
        severity: "WARN",
        message: "Native exit flush did not finish; exiting without it",
        attributes: {
          step: "telemetry.shutdown",
          outcome: "timed-out",
          timeoutMs: 10,
        },
      },
    ]);
  });
  it("still exits, with the run's code, when the flush rejects", async () => {
    const { lines, log } = recorder();
    const process_ = lifecycle();

    await exitAfterCleanup({
      exitCode: 1,
      armBackstop: process_.armBackstop,
      exit: process_.exit,
      log,
      steps: [
        {
          ...process_.step("telemetry.shutdown", () =>
            Promise.reject(new Error("collector unreachable")),
          ),
          flush: true,
        },
      ],
    });

    expect(process_.exits).toEqual([1]);
    expect(lines[0]).toMatchObject({
      severity: "WARN",
      attributes: { step: "telemetry.shutdown", outcome: "failed" },
    });
  });
  it("runs every later step and exits 1 when a cleanup step fails", async () => {
    const { lines, log } = recorder();
    const process_ = lifecycle();

    await exitAfterCleanup({
      exitCode: 0,
      armBackstop: process_.armBackstop,
      exit: process_.exit,
      log,
      attributes: { taskQueue: "proj-rendering" },
      steps: [
        process_.step("connection.close", () => Promise.reject(unavailable())),
        { ...process_.step("telemetry.shutdown"), flush: true },
        process_.step("ownership.release"),
      ],
    });

    expect(process_.events).toContain("telemetry.shutdown finished");
    expect(process_.events).toContain("ownership.release finished");
    expect(process_.exits).toEqual([1]);
    expect(lines).toEqual([
      {
        severity: "ERROR",
        message: "Native process cleanup failed",
        attributes: {
          taskQueue: "proj-rendering",
          step: "connection.close",
          errorName: "Error",
          grpcCode: 14,
          transient: true,
        },
      },
    ]);
  });
  it("leaves a hung cleanup step to the armed backstop, which exits 1", async () => {
    const { log } = recorder();
    const exits: number[] = [];
    const timers: (() => void)[] = [];
    const armBackstop = exitBackstop({
      exit: (code) => exits.push(code),
      log,
      setTimer: (fn) => {
        timers.push(fn);
      },
    });

    // Closing a connection to an unreachable Temporal never returns.
    void exitAfterCleanup({
      exitCode: 1,
      armBackstop,
      exit: (code) => exits.push(code),
      log,
      steps: [{ name: "connection.close", run: () => new Promise(() => {}) }],
    });
    await Promise.resolve();

    expect(timers).toHaveLength(1);
    expect(exits).toEqual([]);
    timers[0]();
    expect(exits).toEqual([1]);
  });
});
