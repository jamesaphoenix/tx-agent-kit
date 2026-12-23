// What the log, Sentry and Temporal get to see of an error: what failed, where and why, but none of
// the data that it quotes. A failed query, for example, quotes the session token it looked for.
import { isReadonlyArray } from "@tx-agent-kit/query";
import { Cause, Predicate } from "effect";

/** Masks keys, passwords, tokens and email addresses in a text, and what a failed query looked for. */
export const redactTelemetry = (value: string): string =>
  value
    // Drizzle ends the text of a failed query with its parameters.
    .replace(/\nparams: .*/s, "")
    // The name and the password in the address of a database.
    .replace(/:\/\/[^\s/]+@/g, "://[REDACTED]@")
    .replace(/(bearer\s+)[^\s]+/gi, "$1[REDACTED]")
    // SQL has a placeholder instead of the value: `"token" = $1` or `"token" = ?`.
    .replace(
      /((?:api[_-]?key|secret|password|token)["']?\s*[:=]\s*)(?!(?:\$\d+|\?)(?:[\s),]|$))("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, "[EMAIL]")
    .slice(0, 4096);

const textOf = <Value>(value: Value, field: string) =>
  Predicate.hasProperty(value, field) && typeof value[field] === "string"
    ? value[field]
    : undefined;

const messageOf = <Thrown>(thrown: Thrown): string => {
  const message =
    textOf(thrown, "message") ??
    (typeof thrown === "string" ? thrown : `${typeof thrown} without a message`);
  // JSON.parse and a database (SQLSTATE class 22) quote the text that they could not read.
  const quotesInput =
    thrown instanceof SyntaxError || /^22\w{3}$/.test(textOf(thrown, "code") ?? "");
  return redactTelemetry(quotesInput ? message.replace(/".*"/s, '"…"') : message);
};

/** An `AggregateError` has several causes, such as one for each address of a host. One is enough. */
const causeOf = <Thrown>(thrown: Thrown) => {
  if (Predicate.hasProperty(thrown, "cause") && thrown.cause !== undefined) return thrown.cause;
  return Predicate.hasProperty(thrown, "errors") && isReadonlyArray(thrown.errors)
    ? thrown.errors[0]
    : undefined;
};

const copyOf = <Thrown>(thrown: Thrown, causes: number): Error => {
  // Effect.tryPromise puts what was thrown into an error that says nothing itself.
  if (Cause.isUnknownError(thrown) && thrown.cause !== undefined)
    return copyOf(thrown.cause, causes);
  const message = messageOf(thrown);
  const copy = new Error(message);
  copy.name = [textOf(thrown, "name") ?? "Error", textOf(thrown, "code")]
    .filter((part) => part !== undefined)
    .join(" ");
  const frames = textOf(thrown, "stack")?.match(/^\s+at .*$/gm) ?? [];
  copy.stack = [`${copy.name}: ${message}`, ...frames].join("\n");
  const cause = causeOf(thrown);
  if (causes > 0 && cause !== undefined) copy.cause = copyOf(cause, causes - 1);
  return copy;
};

/** A copy of an error and of what caused it, without the data that they quote. */
export const safeError = <Thrown>(thrown: Thrown): Error => copyOf(thrown, 10);

const messages = ({ message, cause }: Error): string =>
  cause instanceof Error ? `${message}: ${messages(cause)}` : message;

/** What failed and why, for where only one line fits. */
export const errorText = <Thrown>(thrown: Thrown): string => messages(safeError(thrown));

/** The same for everything that a program failed with. */
export const safeCause = <E>(cause: Cause.Cause<E>): Cause.Cause<Error> =>
  Cause.fromReasons(
    cause.reasons.map((reason) =>
      Cause.isInterruptReason(reason)
        ? reason
        : Cause.makeFailReason(
            safeError(Cause.isFailReason(reason) ? reason.error : reason.defect),
          ).annotate(Cause.reasonAnnotations(reason)),
    ),
  );
