import { expect, it } from "@effect/vitest";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Exit, Fiber, Layer, Scope } from "effect";
import { HttpServer } from "effect/http";
import { TestClock } from "effect/testing";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { apiServer } from "./server";

it.effect("still answers a request that takes 54 seconds after it was told to stop", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const server = yield* Layer.buildWithScope(
      apiServer(env, { port: 0, host: "127.0.0.1" }),
      scope,
    );
    const url = yield* HttpServer.addressFormattedWith(Effect.succeed).pipe(
      Effect.provide(server),
    );
    const signIn = request(`${url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", expect: "100-continue" },
    });
    signIn.flushHeaders();
    // The API reads this request, and waits for the rest of it.
    yield* Effect.promise(() => once(signIn, "continue"));

    const stop = yield* Effect.forkChild(Scope.close(scope, Exit.void));
    yield* TestClock.adjust("54 seconds");
    const response = yield* Effect.callback<IncomingMessage, Error>((resume) => {
      signIn
        .once("response", (answer) => resume(Effect.succeed(answer)))
        .once("error", (error) => resume(Effect.fail(error)))
        .end("{}");
    });
    expect(response.statusCode).toBe(400);
    yield* Fiber.join(stop);
  }),
);
