import { Authentication, Principal } from "@tx-agent-kit/application/api";
import { AuthenticationError } from "@tx-agent-kit/runtime/errors";
import { Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { RequestApp } from "./run-operation";

/** Signs the caller in once per request and passes them to the operation. */
export const AuthenticationLive = Layer.succeed(Authentication, (httpEffect) =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const app = yield* RequestApp;
    if (!app) {
      return yield* new AuthenticationError({ message: "Please sign in to continue." });
    }
    const actor = yield* app
      .authenticate(new Headers(req.headers))
      .pipe(
        Effect.mapError(
          () =>
            new AuthenticationError({
              message: "Please sign in to continue.",
            }),
        ),
      );
    if (!actor) {
      return yield* new AuthenticationError({ message: "Please sign in to continue." });
    }
    return yield* httpEffect.pipe(Effect.provideService(Principal, actor));
  }),
);
