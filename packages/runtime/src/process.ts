// How the API and the worker run as processes: what they print, how they stop and what they report.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { project } from "@tx-agent-kit/config";
import { Cause, Effect, Exit, Logger } from "effect";
import { openNodeAppEnv, type AppEnv } from "./env";
import { captureServerException } from "./sentry";
import { readDatabaseUrls, readSettings, type Settings } from "./settings";

/**
 * What a process prints. A deployed one prints a line of JSON with only the text and the
 * annotations of a log, because an error may quote what a user typed.
 */
export const processLogger = (environment: Settings["ENVIRONMENT"]) =>
  Logger.layer([
    environment === "local"
      ? Logger.consolePretty()
      : Logger.withLeveledConsole(
          Logger.map(
            Logger.formatStructured,
            ({ level, message, annotations }) =>
              JSON.stringify({
                severity: level,
                message: [message]
                  .flat()
                  .filter((part) => typeof part === "string")
                  .join(" "),
                attributes: annotations,
              }),
          ),
        ),
  ]);

/**
 * Runs the parts of a process side by side until one fails, or until the process gets SIGINT or
 * SIGTERM. The parts then finish what they are doing. That may take a minute, and
 * docker-compose.deploy.yml gives a container a little longer.
 */
export const runProcess = <E>(
  name: "api" | "worker",
  parts: (env: AppEnv) => readonly Effect.Effect<never, E>[],
): void => {
  // Nothing runs yet, so a missing setting ends the process here and Node prints which one.
  const given = readSettings();
  const settings = {
    OTEL_SERVICE_NAME: `${project.slug}-${given.ENVIRONMENT}-${name}`,
    ...given,
  };
  const { env, dispose } = openNodeAppEnv({
    urls: readDatabaseUrls(),
    overrides: settings,
  });

  const reportFailure = <F>(cause: Cause.Cause<F>) =>
    Effect.logError(`The ${name} process stopped with an error`, cause).pipe(
      Effect.annotateLogs({
        error: Cause.prettyErrors(cause).map((error) => error.name).join(", "),
      }),
      Effect.andThen(
        Effect.promise(() =>
          captureServerException(settings, {
            errorType: "ProcessFailed",
            message: `The ${name} process stopped with an error`,
            tags: { process: name },
          }),
        ),
      ),
    );

  /** Never wins its race. When the process stops, for any reason, this ends it a minute later. */
  const stopDeadline = Effect.never.pipe(
    Effect.onInterrupt(() =>
      Effect.logError(`The ${name} process did not stop within a minute`).pipe(
        Effect.andThen(Effect.sync((): void => process.exit(1))),
        Effect.delay("1 minute"),
        Effect.forkDetach,
      ),
    ),
  );

  // Each part reports its own failure, so that a report never waits for the other parts to stop.
  const running = parts(env).map(Effect.tapCause(reportFailure));

  Effect.logInfo(`The ${name} process has started`).pipe(
    Effect.andThen(Effect.raceAllFirst([...running, stopDeadline])),
    Effect.ensuring(
      Effect.promise(dispose).pipe(Effect.tapCause(reportFailure)),
    ),
    Effect.provide(processLogger(settings.ENVIRONMENT)),
    NodeRuntime.runMain({
      disableErrorReporting: true,
      // Being told to stop is not a failure.
      teardown: (exit, onExit) =>
        onExit(
          Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) ? 1 : 0,
        ),
    }),
  );
};
