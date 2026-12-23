import { DrizzleQueryError } from "drizzle-orm";
import { Cause, Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import { fromCause } from "./errors";
import { errorText, redactTelemetry, safeCause, safeError } from "./safe-errors";

/** What a database driver throws. The values of the row are in `detail` and `where`. */
const databaseError = (code: string, message: string) =>
  Object.assign(new Error(message), {
    name: "error",
    code,
    detail: "Key (email)=(ada@example.test) already exists.",
    where: "unnamed portal parameter $1 = 'ada'",
  });

const duplicate = new DrizzleQueryError(
  'insert into "user" ("email") values ($1)',
  ["ada@example.test"],
  databaseError("23505", 'duplicate key value violates unique constraint "user_email_key"'),
);

const unreadableJson = () => {
  try {
    return JSON.parse("ada lovelace");
  } catch (error) {
    return error;
  }
};

describe("an error in the log and in Sentry", () => {
  it("says what failed, where and why, without the values", () => {
    const printed = Cause.pretty(safeCause(Cause.fail(duplicate)));
    expect(printed).toContain('Failed query: insert into "user" ("email") values ($1)');
    expect(printed).toContain(
      '[cause]: error 23505: duplicate key value violates unique constraint "user_email_key"',
    );
    expect(printed).toContain("safe-errors.test.ts:");
    expect(printed).not.toMatch(/ada|params/);
  });

  it("names the operation that it happened in", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.die(duplicate).pipe(Effect.withSpan("application.listOrganizations")),
    );
    const printed = Cause.pretty(safeCause(Exit.isFailure(exit) ? exit.cause : Cause.empty));
    expect(printed).toContain("at application.listOrganizations (");
    expect(printed).toContain("error 23505");
  });

  it.each([
    [
      databaseError("22P02", 'invalid input syntax for type uuid: "ada "the" countess"'),
      'invalid input syntax for type uuid: "…"',
    ],
    [unreadableJson(), `Unexpected token 'a', "…" is not valid JSON`],
    [new Error("Could not mail ada.l+test@mail.example.test"), "Could not mail [EMAIL]"],
    [new Error("Refused: Bearer abc.def"), "Refused: Bearer [REDACTED]"],
    [
      new Error("Cannot reach redis://app:hunter@2@localhost:6379/0"),
      "Cannot reach redis://[REDACTED]@localhost:6379/0",
    ],
    [
      new Error(`Refused {"token": "a \\"b\\" c", "id": 1} with password='hunter 2'`),
      `Refused {"token": [REDACTED], "id": 1} with password=[REDACTED]`,
    ],
    [
      new Error('where ("token" = $1 and "secret" = ?), password = $1$salt$hash'),
      'where ("token" = $1 and "secret" = ?), password = [REDACTED]',
    ],
    [new Cause.UnknownError(new Error("It is down"), "An error occurred"), "It is down"],
    [{ message: "No such price" }, "No such price"],
    ["The connection was closed", "The connection was closed"],
    [{ email: "ada@example.test" }, "object without a message"],
    [undefined, "undefined without a message"],
  ])("shortens %o", (thrown, message) => {
    expect(safeError(thrown).message).toBe(message);
  });

  it("names the reason when an address was tried in more than one way", () => {
    // What Node throws when nothing listens on `localhost`, neither for IPv6 nor for IPv4.
    const refused = Object.assign(
      new AggregateError([
        Object.assign(new Error("connect ECONNREFUSED ::1:5432"), { code: "ECONNREFUSED" }),
        Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
      ]),
      { code: "ECONNREFUSED" },
    );
    expect(Cause.pretty(safeCause(Cause.fail(refused)))).toContain(
      "[cause]: Error ECONNREFUSED: connect ECONNREFUSED ::1:5432",
    );
  });

  it("ends for an error that causes itself", () => {
    const error = new Error("Round and round");
    error.cause = error;
    expect(Cause.pretty(safeCause(Cause.fail(error)))).toContain("Round and round");
  });

  it("fits in one line", () => {
    expect(errorText(fromCause(duplicate))).toBe(
      'Unable to complete the operation: Failed query: insert into "user" ("email") values ($1): duplicate key value violates unique constraint "user_email_key"',
    );
  });

  it("keeps an interruption", () => {
    expect(Cause.hasInterruptsOnly(safeCause(Cause.interrupt(1)))).toBe(true);
  });
});

it("masks keys and addresses in any text, but not the path of a package", () => {
  expect(redactTelemetry("Bearer abc token=xyz password=secret ada@example.test")).toBe(
    "Bearer [REDACTED] token=[REDACTED] password=[REDACTED] [EMAIL]",
  );
  // Better Auth logs the message of an error as a text.
  expect(redactTelemetry(`Introspection error: ${duplicate.message}`)).toBe(
    'Introspection error: Failed query: insert into "user" ("email") values ($1)',
  );
  const path = "/app/node_modules/.pnpm/drizzle-orm@1.0.0-rc.4/node_modules/drizzle-orm/index.js:1:2";
  expect(redactTelemetry(path)).toBe(path);
  expect(redactTelemetry("x".repeat(9000))).toHaveLength(4096);
});
