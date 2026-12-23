import { DrizzleQueryError } from "drizzle-orm";
import { Cause, Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { fromCause } from "./errors";
import { printing, printLog } from "./logger";

const duplicate = new DrizzleQueryError(
  'insert into "user" ("email") values ($1)',
  ["ada@example.test"],
  Object.assign(new Error('duplicate key value violates unique constraint "user_email_key"'), {
    code: "23505",
    detail: "Key (email)=(ada@example.test) already exists.",
  }),
);

/** What `program` prints in an environment, one text for each call of the console. */
const printedBy = async (environment: string, program: Effect.Effect<void>) => {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug", "group"] as const)
    vi.spyOn(console, method).mockImplementation((...parts: string[]) => {
      lines.push(parts.join(" "));
    });
  await Effect.runPromise(Effect.provide(program, printing(environment)));
  vi.restoreAllMocks();
  return lines;
};

describe("a deployed process", () => {
  it.each([
    { given: "an error", reason: duplicate },
    { given: "an error that has it as its cause", reason: fromCause(duplicate) },
    { given: "what a program failed with", reason: Cause.fail(duplicate) },
  ])("prints a line of JSON with the whole reason and no data, for $given", async ({ reason }) => {
    const lines = await printedBy(
      "prod",
      Effect.logWarning("A step failed", reason).pipe(
        Effect.annotateLogs({ step: "sendPendingEmails", failures: 2 }),
        Effect.withSpan("worker.step"),
      ),
    );

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      severity: "WARN",
      message: "A step failed",
      timestamp: expect.stringMatching(/^\d{4}-.*Z$/),
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      attributes: { step: "sendPendingEmails", failures: 2 },
      error: expect.stringMatching(
        /Failed query: insert into "user".*Error 23505: duplicate key value violates unique constraint "user_email_key"/s,
      ),
    });
    expect(lines[0]).not.toContain("ada@");
  });

  it("masks what a text holds, and leaves out the details of a request", async () => {
    const lines = await printedBy("prod", Effect.logDebug("GET /api/modules"));
    expect(lines).toEqual([]);
    const [line] = await printedBy("prod", Effect.logInfo("Mailed ada@example.test"));
    expect(JSON.parse(line)).toMatchObject({ severity: "INFO", message: "Mailed [EMAIL]" });
  });
});

it("shows a developer everything, on their own machine", async () => {
  const shown = (
    await printedBy(
      "local",
      Effect.logDebug("GET /api/modules").pipe(
        Effect.andThen(Effect.logError("A step failed", Cause.fail(duplicate))),
      ),
    )
  ).join("\n");
  expect(shown).toContain("GET /api/modules");
  expect(shown).toContain("ada@example.test");
});

it("logs from code outside Effect", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  printLog(Effect.logWarning("A database connection was lost", new Error("read ECONNRESET")));
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("read ECONNRESET"));
  warn.mockRestore();
});
