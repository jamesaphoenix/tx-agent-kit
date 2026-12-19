// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { App } from "@/app";
import { getActiveTenantId, setActiveTenantId } from "@/lib/edge-client";
import { UiError } from "@/lib/errors";
import { AuthPage } from "@/pages/auth";
import { AppRoute } from "@/routes";
import { makeWebTestEnv } from "@/testing";

describe("AuthPage and session redirect flows", () => {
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

  it.effect("redirects unauthenticated visits on app routes to /sign-in", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/features",
        auth: {
          getSession: () => Effect.succeed(null),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Sign in" }))
          .toExist();
        expect(env.history.entries().at(-1)).toBe(
          "/sign-in?returnTo=%2Ffeatures",
        );
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "redirects /app, /org, and /org/:tenantId/billing cleanly while preserving org and checkout params",
    () =>
      Effect.gen(function* () {
        for (const [legacyPath, expectedEntry, expectedHeading] of [
          ["/app", "/dashboard", "Acme Corp"],
          ["/org", "/dashboard", "Acme Corp"],
          ["/org/org-1/billing", "/billing?org=org-1", "Billing"],
          [
            "/org/org-2/billing?checkout=success",
            "/billing?org=org-2&checkout=success",
            "Billing",
          ],
        ] as const) {
          const env = makeWebTestEnv({
            url: legacyPath,
            edge: {
              organizations: [
                { id: "org-1", name: "Acme Corp", role: "owner" },
                { id: "org-2", name: "Beta Labs", role: "owner" },
              ],
            },
          });
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
            yield* play.expect(Locator.text(expectedHeading)).toExist();
            expect(env.history.entries().at(-1)).toBe(expectedEntry);
            if (legacyPath.includes("org-2")) {
              yield* play.expect(Locator.text("Beta Labs")).toExist();
            }
          }).pipe(env.provide);
        }
      }),
  );

  it.effect(
    "preserves full OAuth signed query parameters (sig, exp, extra) on /authorize and across sign-in returnTo",
    () =>
      Effect.gen(function* () {
        const receivedConsentQueries: Array<{
          readonly accept: boolean;
          readonly oauthQuery: string;
        }> = [];
        const rawAuthQuery =
          "client_id=c1&scope=openid&sig=abc&exp=999&consent_code=cc-1&code_challenge=ch1&code_challenge_method=S256&response_type=code&resource=https%3A%2F%2Fapi.example.test";

        // 1. Authenticated visit to /authorize passes full raw query to consentOAuth.
        const authedEnv = makeWebTestEnv({
          url: `/authorize?${rawAuthQuery}`,
          auth: {
            consentOAuth: ({ accept, oauthQuery }) => {
              receivedConsentQueries.push({ accept, oauthQuery });
              return Effect.succeed({
                url: "https://client.example.test/callback?code=auth-code-1",
              });
            },
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(
              HtmlLocator.role("heading", { name: "Authorize an integration" }),
            )
            .toExist();
          yield* play.click(HtmlLocator.role("button", { name: "Approve" }));
          expect(receivedConsentQueries).toHaveLength(1);
          const sent = new URLSearchParams(
            receivedConsentQueries[0]?.oauthQuery ?? "",
          );
          expect(sent.get("client_id")).toBe("c1");
          expect(sent.get("scope")).toBe("openid");
          expect(sent.get("sig")).toBe("abc");
          expect(sent.get("exp")).toBe("999");
          expect(sent.get("consent_code")).toBe("cc-1");
          expect(sent.get("code_challenge")).toBe("ch1");
          expect(sent.get("code_challenge_method")).toBe("S256");
          expect(sent.get("response_type")).toBe("code");
          expect(sent.get("resource")).toBe("https://api.example.test");
          expect(authedEnv.history.loaded()).toContain(
            "https://client.example.test/callback?code=auth-code-1",
          );
        }).pipe(authedEnv.provide);

        // 2. Unauthenticated visit to /authorize preserves full query in Sign in first link
        // and signing in returns to /authorize with sig + exp intact.
        const anonEnv = makeWebTestEnv({
          url: "/authorize?client_id=c1&scope=openid&sig=abc&exp=999",
          auth: {
            getSession: () => Effect.succeed(null),
          },
        });

        let signInHref = "";
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const signInLink = HtmlLocator.role("link", { name: "Sign in first" });
          yield* play.expect(signInLink).toExist();
          const linkNode = signInLink.all(play.root.container)[0];
          signInHref = String(linkNode?.attrs.href ?? "");
          const decodedReturnTo = new URL(
            signInHref,
            "http://localhost",
          ).searchParams.get("returnTo");
          expect(decodedReturnTo).toBe(
            "/authorize?client_id=c1&scope=openid&sig=abc&exp=999",
          );
        }).pipe(anonEnv.provide);

        // 3. Complete sign-in with that returnTo -> lands back on /authorize preserving sig + exp.
        const returnEnv = makeWebTestEnv({ url: signInHref });
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.type(
            HtmlLocator.label("Email address"),
            "owner@example.test",
          );
          yield* play.type(
            HtmlLocator.label("Password"),
            "correct-password-123",
          );
          yield* play.submit(Locator.tag("form"));
          yield* play
            .expect(
              HtmlLocator.role("heading", { name: "Authorize an integration" }),
            )
            .toExist();
          const finalUrl = new URL(
            returnEnv.history.entries().at(-1) ?? "/",
            "http://localhost",
          );
          expect(finalUrl.pathname).toBe("/authorize");
          expect(finalUrl.searchParams.get("sig")).toBe("abc");
          expect(finalUrl.searchParams.get("exp")).toBe("999");
        }).pipe(returnEnv.provide);

        // 4. Unauthenticated visit to /device?user_code=ABCD-1234 preserves user_code in Sign in first link.
        const deviceEnv = makeWebTestEnv({
          url: "/device?user_code=ABCD-1234",
          auth: {
            getSession: () => Effect.succeed(null),
          },
        });
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const signInLink = HtmlLocator.role("link", { name: "Sign in first" });
          yield* play.expect(signInLink).toExist();
          const href = String(
            signInLink.all(play.root.container)[0]?.attrs.href ?? "",
          );
          const decodedReturnTo = new URL(
            href,
            "http://localhost",
          ).searchParams.get("returnTo");
          expect(decodedReturnTo).toBe("/device?user_code=ABCD-1234");
        }).pipe(deviceEnv.provide);
      }),
  );

  it.effect(
    "switches immediately to newly created Org B from /onboarding without bouncing back to Org A",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/dashboard",
          edge: {
            organizations: [{ id: "org-1", name: "Acme Corp", role: "owner" }],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(Locator.text("Acme Corp")).toExist();

          // Navigate to /onboarding via org switcher "+ Create organization".
          yield* play.change(
            HtmlLocator.role("combobox", { name: "Switch organization" }),
            "__create__",
          );
          yield* play
            .expect(
              HtmlLocator.role("heading", { name: "Create an organization" }),
            )
            .toExist();

          // Create Org B.
          yield* play.type(HtmlLocator.label("Organization name"), "Beta Labs");
          yield* play.submit(Locator.tag("form"));

          // Verify we land on /dashboard?org=<orgB> and switch to Beta Labs (not bouncing back to Acme Corp).
          const createdOrg = env.state.organizations.find(
            (o) => o.name === "Beta Labs",
          );
          expect(createdOrg).toBeDefined();
          yield* play
            .expect(
              Locator.text("Beta Labs").pipe(
                Locator.inside(Locator.attr("data-app-status", "true")),
              ),
            )
            .toExist();
          expect(getActiveTenantId()).toBe(createdOrg?.id);
        }).pipe(env.provide);
      }),
  );

  it.effect("clears activeTenantId on sign-out so no tenant header leaks", () =>
    Effect.gen(function* () {
      setActiveTenantId(null);
      const env = makeWebTestEnv({
        url: "/dashboard",
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.text("Acme Corp")).toExist();
        expect(getActiveTenantId()).toBe("org-1");

        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        expect(getActiveTenantId()).toBeUndefined();
        expect(env.history.entries().at(-1)).toBe("/sign-in");
      }).pipe(env.provide);
    }),
  );
});
