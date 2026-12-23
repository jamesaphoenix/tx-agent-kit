// What this app prints. An error always comes with everything that caused it. Outside a developer's
// machine, no entry shows the data that an error quotes (see safe-errors.ts).
import { Array as Arr, Cause, Context, Effect, Logger, References } from "effect";
import { redactTelemetry, safeCause } from "./safe-errors";

/** Makes an entry safe before it reaches `logger`. An error beside the text counts as its cause. */
export const safeLogger = <Output>(logger: Logger.Logger<string, Output>) =>
  Logger.make((options) => {
    const parts = Arr.ensure(options.message);
    const cause = parts
      .filter((part) => part instanceof Error)
      .reduce((all, error) => Cause.combine(all, Cause.fail(error)), options.cause);
    return logger.log({
      ...options,
      message: redactTelemetry(parts.filter((part) => typeof part === "string").join(" ")),
      cause: safeCause(cause),
    });
  });

const jsonLogger = Logger.withLeveledConsole(
  safeLogger(
    Logger.make((options) => {
      const { level, message, annotations, cause, timestamp } =
        Logger.formatStructured.log(options);
      const { span } = options.fiber.cache;
      return JSON.stringify({
        severity: level,
        message,
        timestamp,
        ...(span ? { trace_id: span.traceId, span_id: span.spanId } : {}),
        attributes: annotations,
        ...(cause !== undefined ? { error: cause } : {}),
      });
    }),
  ),
);

/** For a person on a developer's machine, and a line of JSON for each entry anywhere else. */
export const consoleLogger = (environment: string | undefined) =>
  environment === "local" ? Logger.consolePretty() : jsonLogger;

/** The services with which a program prints what it logs. */
export const printing = (environment: string | undefined): Context.Context<never> =>
  Context.make(Logger.CurrentLoggers, new Set([consoleLogger(environment)])).pipe(
    Context.add(References.MinimumLogLevel, environment === "local" ? "Debug" : "Info"),
  );

/** Logs from code outside Effect, such as the callback of a library. */
export const printLog = (entry: Effect.Effect<void>, environment?: string): void =>
  Effect.runSync(Effect.provide(entry, printing(environment)));
