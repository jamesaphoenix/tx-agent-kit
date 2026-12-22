// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { UiError } from "@/lib/errors";
import { makeWebTestEnv } from "@/testing";
import { AuthPage } from "./auth-page";

describe("Sign-in and sign-up", () => {
  it.effect("shows client validation errors and server auth errors on sign-in", () =>
    Effect.gen(function* () {
      let signInAttempts = 0;
      const env = makeWebTestEnv({
        url: "/sign-in",
        auth: {
          signIn: ({ email }) => {
            signInAttempts += 1;
            if (email === "wrong@example.test") {
              return Effect.fail(
                new UiError({
                  code: "InvalidCredentials",
                  message: "Invalid email or password.",
                }),
              );
            }
            return Effect.succeed({});
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AuthPage, { mode: "sign-in" });

        // Submit empty form -> validation error without calling auth service.
        yield* play.submit(Locator.tag("form"));
        yield* play
          .expect(Locator.text("Please enter a valid email address and password."))
          .toExist();
        expect(signInAttempts).toBe(0);

        // Submit invalid credentials -> surfaces typed server error.
        yield* play.type(HtmlLocator.label("Email address"), "wrong@example.test");
        yield* play.type(HtmlLocator.label("Password"), "incorrect-pass");
        yield* play.submit(Locator.tag("form"));
        yield* play
          .expect(Locator.text("Invalid email or password."))
          .toExist();
        expect(signInAttempts).toBe(1);

        // Submit valid credentials -> redirects to /dashboard.
        yield* play.type(HtmlLocator.label("Email address"), "owner@example.test");
        yield* play.type(HtmlLocator.label("Password"), "correct-password-123");
        yield* play.submit(Locator.tag("form"));
        expect(signInAttempts).toBe(2);
        expect(env.history.entries()).toContain("/dashboard");
      }).pipe(env.provide);
    }),
  );

  it.effect("validates password length on sign-up and redirects on success", () =>
    Effect.gen(function* () {
      const created: Array<{ name: string; email: string }> = [];
      const env = makeWebTestEnv({
        url: "/sign-up?returnTo=%2Ffeatures",
        auth: {
          signUp: ({ name, email }) => {
            created.push({ name, email });
            return Effect.succeed({});
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AuthPage, {
          mode: "sign-up",
          returnTo: "/features",
        });

        yield* play.type(HtmlLocator.label("Full name"), "Taylor Builder");
        yield* play.type(HtmlLocator.label("Email address"), "taylor@example.test");
        yield* play.type(HtmlLocator.label("Password"), "short");
        yield* play.submit(Locator.tag("form"));
        yield* play
          .expect(Locator.text("Password must be at least 12 characters."))
          .toExist();
        expect(created).toHaveLength(0);

        yield* play.type(
          HtmlLocator.label("Password"),
          "very-strong-password-123",
        );
        yield* play.submit(Locator.tag("form"));
        expect(created).toEqual([
          { name: "Taylor Builder", email: "taylor@example.test" },
        ]);
        expect(env.history.entries()).toContain("/features");
      }).pipe(env.provide);
    }),
  );
});
