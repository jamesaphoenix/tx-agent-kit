// Checks what staging and prod need before they start. The API and the worker read their settings
// with the same functions, so what passes here is what they accept.
import {
  filledIn,
  readDatabaseUrls,
  readSettings,
  readTemporalSettings,
  type Variables,
} from "@tx-agent-kit/runtime";
import { Effect, Result } from "effect";
import { fail, pass, report, warn, type CheckReport } from "./checks.ts";
import type { Environment } from "./choices.ts";
import { runSql } from "./database.ts";
import { causeMessage } from "./errors.ts";
import { redactDatabaseUrlsInText } from "./state.ts";

type DeployedEnvironment = Exclude<Environment, "local">;

const attempt = <A>(read: () => A) =>
  Result.try({
    try: read,
    catch: (cause) => redactDatabaseUrlsInText(causeMessage(cause)),
  });

const checkSecrets = (environment: DeployedEnvironment, variables: Variables) => {
  const unresolved = Object.entries(filledIn(variables))
    .filter(([, value]) => value?.startsWith("op://"))
    .map(([name]) => name);
  return unresolved.length === 0
    ? pass("secrets", "Every 1Password reference has been filled in.")
    : fail(
        "secrets",
        `These still hold a 1Password reference: ${unresolved.join(", ")}.`,
        `Run this with OP_VAULT=<vault> op run --env-file=deploy/env/${environment}.env.template -- in front.`,
      );
};

const checkSettings = (environment: DeployedEnvironment, variables: Variables) =>
  Result.match(
    attempt(() => readSettings(variables)),
    {
      onFailure: (message) => fail("settings", message),
      onSuccess: ({ ENVIRONMENT, APP_URL }) => {
        if (ENVIRONMENT !== environment)
          return fail("settings", `These are the settings of ${ENVIRONMENT}, not ${environment}.`);
        // Browsers only keep the sign-in cookie on https.
        return URL.canParse(APP_URL) && new URL(APP_URL).protocol === "https:"
          ? pass("settings", `The API and the worker accept these settings (${APP_URL}).`)
          : fail("settings", "APP_URL has to be an https:// address.");
      },
    },
  );

const checkTemporal = (environment: DeployedEnvironment, variables: Variables) =>
  filledIn(variables).TEMPORAL_ENABLED === "true"
    ? [
        Result.match(
          attempt(() => readTemporalSettings(environment, variables)),
          {
            onFailure: (message) => fail("temporal", message),
            onSuccess: ({ TEMPORAL_ADDRESS, TEMPORAL_NAMESPACE }) =>
              pass(
                "temporal",
                `The worker runs jobs from the namespace ${TEMPORAL_NAMESPACE} on ${TEMPORAL_ADDRESS}.`,
              ),
          },
        ),
      ]
    : [];

const checkDatabase = (name: string, url: string) =>
  runSql(url, ["SELECT 1"]).pipe(
    Effect.match({
      onSuccess: () => pass("database", `${name} answers.`),
      onFailure: ({ message }) =>
        fail("database", `${name} does not answer: ${redactDatabaseUrlsInText(message)}`),
    }),
  );

/** Only reads, and connects to the databases only when asked to. */
export const checkDeployment = (
  environment: DeployedEnvironment,
  options: { readonly connect: boolean; readonly variables?: Variables },
): Effect.Effect<CheckReport & { readonly environment: DeployedEnvironment }> =>
  Effect.gen(function* () {
    const variables = options.variables ?? process.env;
    const urls = attempt(() => readDatabaseUrls(variables));
    const databases = Result.isFailure(urls)
      ? [fail("database", urls.failure)]
      : options.connect
        ? yield* Effect.forEach(
            Object.entries(urls.success),
            ([name, url]) => checkDatabase(name, url),
            { concurrency: "unbounded" },
          )
        : [
            warn(
              "database",
              "The database addresses are set, but nothing has connected to them.",
              "Add --connect to run SELECT 1 on each.",
            ),
          ];
    return {
      environment,
      ...report([
        checkSecrets(environment, variables),
        checkSettings(environment, variables),
        ...checkTemporal(environment, variables),
        ...databases,
      ]),
    };
  });
