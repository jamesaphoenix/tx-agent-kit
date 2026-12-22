import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { CliCommandError } from "../errors";
import { CliExecution } from "../execution";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";

const authLoginCommand = Command.make(
  "login",
  {
    url: Flag.String("url").pipe(
      Flag.withDescription("Remote API origin URL (HTTPS, or localhost HTTP)"),
    ),
    tokenEnv: Flag.String("token-env").pipe(
      Flag.optional,
      Flag.withDescription(
        "Environment variable name containing a pre-issued bearer token",
      ),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      if (Option.isNone(shared.profile)) {
        return yield* new CliCommandError({
            code: "PROFILE_REQUIRED",
            message: "Remote login requires --profile NAME --url URL.",
          });
      }
      const exec = yield* CliExecution;
      const outcome = yield* exec.loginProfile({
        profile: shared.profile.value,
        url: config.url,
        tokenEnv: Option.getOrUndefined(config.tokenEnv),
      });
      yield* emitCommandOutput("auth login", outcome, shared);
    }),
).pipe(Command.withDescription("Authenticate and store a named remote CLI profile"));

const authLogoutCommand = Command.make("logout", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    if (Option.isNone(shared.profile)) {
      return yield* new CliCommandError({
          code: "PROFILE_REQUIRED",
          message: "Logout requires --profile NAME.",
        });
    }
    const exec = yield* CliExecution;
    const outcome = yield* exec.logoutProfile(shared.profile.value);
    yield* emitCommandOutput("auth logout", outcome, shared);
  }),
).pipe(Command.withDescription("Remove stored credentials for a named remote CLI profile"));

export const authCommand = Command.make("auth").pipe(
  Command.withDescription("Manage named remote CLI profiles"),
  Command.withSubcommands([authLoginCommand, authLogoutCommand]),
);
