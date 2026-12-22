// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { CampaignsPage } from "./campaigns-page";

describe("Campaigns", () => {
  it.effect("CampaignsPage says that its module is off, and offers no form", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/campaigns",
        customResponder: (request) =>
          request.pathname.endsWith("/campaigns")
            ? failureResponse("module_disabled", "This module is not enabled.")
            : new Response(null, { status: 418 }),
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CampaignsPage, {
          tenantId: "org-1",
          admin: true,
        });
        yield* play.expect(Locator.text("Optional module not enabled")).toExist();
        yield* play.expect(HtmlLocator.label("Campaign name")).toBeAbsent();
      }).pipe(env.provide);
    }),
  );

  it.effect("CampaignsPage creates a campaign and enrolls a recipient", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({ url: "/campaigns" });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CampaignsPage, {
          tenantId: "org-1",
          admin: true,
        });

        yield* play.type(HtmlLocator.label("Campaign name"), "Welcome Series");
        yield* play.type(HtmlLocator.label("Trigger key"), "user.signed_up");
        yield* play.type(HtmlLocator.label("Email subject"), "Welcome aboard");
        yield* play.type(
          HtmlLocator.label("Email body"),
          "Thanks for joining our workspace.",
        );
        yield* play.click(
          HtmlLocator.role("button", { name: "Create campaign" }),
        );
        yield* play.expect(Locator.text("Welcome Series")).toExist();

        yield* play.type(
          HtmlLocator.role("textbox", {
            name: "Recipient email for Welcome Series",
          }),
          "customer@example.test",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Enroll" }));
        expect(
          env.requests.some(
            (r) => r.method === "POST" && r.pathname.includes("/enroll"),
          ),
        ).toBe(true);
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "CampaignsPage isolates recipient email inputs per campaign ID",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/campaigns",
          edge: {
            campaigns: [
              {
                id: "camp-1",
                tenantId: "org-1",
                name: "Welcome Series",
                trigger: "user.signed_up",
                steps: [{ delayMs: 0, subject: "Hi", body: "Welcome" }],
                createdAt: 1_700_000_100_000,
                cancelledAt: null,
              },
              {
                id: "camp-2",
                tenantId: "org-1",
                name: "Winback Series",
                trigger: "user.inactive",
                steps: [{ delayMs: 0, subject: "Come back", body: "Miss you" }],
                createdAt: 1_700_000_200_000,
                cancelledAt: null,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(CampaignsPage, {
            tenantId: "org-1",
            admin: true,
          });

          const welcomeInput = HtmlLocator.role("textbox", {
            name: "Recipient email for Welcome Series",
          });
          const winbackInput = HtmlLocator.role("textbox", {
            name: "Recipient email for Winback Series",
          });

          yield* play.type(welcomeInput, "alice@example.test");
          yield* play.expect(welcomeInput).toHaveValue("alice@example.test");
          yield* play.expect(winbackInput).toHaveValue("");

          yield* play.type(winbackInput, "bob@example.test");
          yield* play.expect(welcomeInput).toHaveValue("alice@example.test");
          yield* play.expect(winbackInput).toHaveValue("bob@example.test");
        }).pipe(env.provide);
      }),
  );

  it.effect("CampaignsPage marks a cancelled campaign and stops enrollment", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/campaigns",
        edge: {
          campaigns: [
            {
              id: "camp-1",
              tenantId: "org-1",
              name: "Welcome Series",
              trigger: "user.signed_up",
              steps: [{ delayMs: 0, subject: "Hi", body: "Welcome" }],
              createdAt: 1_700_000_100_000,
              cancelledAt: 1_700_000_300_000,
            },
          ],
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CampaignsPage, {
          tenantId: "org-1",
          admin: true,
        });
        yield* play.expect(Locator.text("Cancelled")).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Enroll" }))
          .toBeAbsent();
      }).pipe(env.provide);
    }),
  );
});
