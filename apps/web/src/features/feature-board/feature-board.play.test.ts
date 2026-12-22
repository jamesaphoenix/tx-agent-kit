// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { errorResponse, makeWebTestEnv } from "@/testing";
import { FeaturesPage } from "./feature-board-page";

describe("FeaturesPage query filtering, cursor pagination, and mutations", () => {
  it.effect("filters, sorts, paginates with @tx-agent-kit/query, creates, votes, and transitions status", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/features",
        edge: {
          features: [
            {
              id: "feat-1",
              tenantId: "org-1",
              title: "Alpha SSO login",
              description: "Enterprise SAML support",
              status: "open",
              userId: "user-1",
              createdAt: 1_700_000_100_000,
            },
            {
              id: "feat-2",
              tenantId: "org-1",
              title: "Beta Webhooks",
              description: "Signed webhook deliveries",
              status: "planned",
              userId: "user-1",
              createdAt: 1_700_000_200_000,
            },
            {
              id: "feat-3",
              tenantId: "org-1",
              title: "Gamma Audit Export",
              description: "CSV export for outbox events",
              status: "done",
              userId: "user-1",
              createdAt: 1_700_000_300_000,
            },
            {
              id: "feat-4",
              tenantId: "org-1",
              title: "Delta Dark Mode",
              description: "OKLCH dark surface tokens",
              status: "open",
              userId: "user-1",
              createdAt: 1_700_000_400_000,
            },
          ],
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(FeaturesPage, {
          tenantId: "org-1",
          admin: true,
          pageSize: 2,
        });

        // Default sort is createdAt desc -> page 1 shows Delta and Gamma.
        yield* play.expect(Locator.text("Delta Dark Mode")).toExist();
        yield* play.expect(Locator.text("Gamma Audit Export")).toExist();
        yield* play.expect(Locator.text("Showing 1-2 of 4")).toExist();

        // Advance cursor pagination to page 2 -> Beta and Alpha.
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* play.expect(Locator.text("Beta Webhooks")).toExist();
        yield* play.expect(Locator.text("Alpha SSO login")).toExist();
        yield* play.expect(Locator.text("Showing 3-4 of 4")).toExist();

        // Go back to page 1.
        yield* play.click(HtmlLocator.role("button", { name: "Previous" }));
        yield* play.expect(Locator.text("Delta Dark Mode")).toExist();

        // Filter by status = planned.
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Filter feature status" }),
          "planned",
        );
        yield* play.expect(Locator.text("Beta Webhooks")).toExist();
        yield* play.expect(Locator.text("Showing 1-1 of 1")).toExist();

        // Clear status filter and search by text.
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Filter feature status" }),
          "all",
        );
        yield* play.type(
          HtmlLocator.role("searchbox", { name: "Search features" }),
          "Alpha",
        );
        yield* play.expect(Locator.text("Alpha SSO login")).toExist();
        yield* play.expect(Locator.text("Showing 1-1 of 1")).toExist();

        // Vote on Alpha SSO login.
        yield* play.click(
          HtmlLocator.role("button", { name: "Vote for Alpha SSO login" }),
        );
        expect(
          env.requests.some(
            (req) =>
              req.method === "POST" &&
              req.pathname.includes("/features/feat-1/vote"),
          ),
        ).toBe(true);

        // Transition status as admin.
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Status for Alpha SSO login" }),
          "in_progress",
        );
        expect(
          env.state.features.find((f) => f.id === "feat-1")?.status,
        ).toBe("in_progress");

        // Clear search and create a new feature request.
        yield* play.type(
          HtmlLocator.role("searchbox", { name: "Search features" }),
          "",
        );
        yield* play.type(
          HtmlLocator.label("Feature title"),
          "Epsilon Usage Alerts",
        );
        yield* play.type(
          HtmlLocator.label("Description"),
          "Alert admins when credit spend crosses 80%.",
        );
        yield* play.submit(Locator.tag("form"));
        yield* play.expect(Locator.text("Epsilon Usage Alerts")).toExist();
        expect(
          env.state.features.some((f) => f.title === "Epsilon Usage Alerts"),
        ).toBe(true);
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "rolls back optimistic votedIds on CommandFailed while preserving prior succeeded votes",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/features",
          edge: {
            features: [
              {
                id: "feat-ok",
                tenantId: "org-1",
                title: "Working Vote Feature",
                description: "Vote succeeds here",
                status: "open",
                userId: "user-1",
                createdAt: 1_700_000_200_000,
              },
              {
                id: "feat-fail",
                tenantId: "org-1",
                title: "Failing Vote Feature",
                description: "Vote fails here",
                status: "open",
                userId: "user-1",
                createdAt: 1_700_000_100_000,
              },
            ],
          },
          customResponder: (req) => {
            if (
              req.method === "POST" &&
              req.pathname.endsWith("/features/feat-fail/vote")
            ) {
              return errorResponse(
                "UnavailableError",
                "Vote service temporarily unavailable.",
                503,
              );
            }
            return new Response(null, { status: 418 });
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(FeaturesPage, {
            tenantId: "org-1",
            admin: true,
            pageSize: 5,
          });

          const okBtn = HtmlLocator.role("button", {
            name: "Vote for Working Vote Feature",
          });
          const failBtn = HtmlLocator.role("button", {
            name: "Vote for Failing Vote Feature",
          });

          yield* play.click(okBtn);
          yield* play.expect(okBtn).toHaveText("Voted");

          yield* play.click(failBtn);
          yield* play.expect(failBtn).toHaveText("Upvote");
          yield* play.expect(okBtn).toHaveText("Voted");
          yield* play
            .expect(Locator.text("Vote service temporarily unavailable."))
            .toExist();
        }).pipe(env.provide);
      }),
  );
});
