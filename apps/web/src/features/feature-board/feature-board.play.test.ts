// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { errorResponse, makeWebTestEnv } from "@/testing";
import { FeaturesPage } from "./feature-board-page";

/** Long enough for a page to stop waiting for more typing. */
const pause = TestClock.adjust("1 second");

describe("FeaturesPage", () => {
  it.effect("pages, sorts, filters and searches on the server, and creates, votes and changes status", () =>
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

        const listRequests = () => env.listRequests("/features");
        const newestFirst = { limit: "2", sortBy: "createdAt", sortOrder: "desc" };

        // Newest first -> page 1 shows Delta and Gamma.
        yield* play.expect(Locator.text("Delta Dark Mode")).toExist();
        yield* play.expect(Locator.text("Gamma Audit Export")).toExist();
        yield* play.expect(Locator.text("Beta Webhooks")).toBeAbsent();
        expect(listRequests()).toEqual([newestFirst]);

        // Page 2 -> Beta and Alpha.
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* pause;
        yield* play.expect(Locator.text("Beta Webhooks")).toExist();
        yield* play.expect(Locator.text("Alpha SSO login")).toExist();
        yield* play.expect(Locator.text("Delta Dark Mode")).toBeAbsent();
        expect(listRequests().at(-1)).toEqual({ ...newestFirst, cursor: "2" });

        // Another order starts again at page 1.
        yield* play.change(HtmlLocator.role("combobox", { name: "Sort field" }), "title");
        yield* play.click(HtmlLocator.role("button", { name: "Toggle sort order" }));
        yield* pause;
        yield* play.expect(Locator.text("Alpha SSO login")).toExist();
        yield* play.expect(Locator.text("Gamma Audit Export")).toBeAbsent();
        expect(listRequests().at(-1)).toEqual({ limit: "2", sortBy: "title", sortOrder: "asc" });

        // Filter by status = planned.
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Filter feature status" }),
          "planned",
        );
        yield* pause;
        yield* play.expect(Locator.text("Beta Webhooks")).toExist();
        yield* play.expect(Locator.text("Alpha SSO login")).toBeAbsent();
        expect(listRequests().at(-1)).toMatchObject({ "filter.status.eq": "planned" });

        // Clear the status filter and search. Five keys make one request.
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Filter feature status" }),
          "all",
        );
        yield* pause;
        const before = listRequests().length;
        for (const typed of ["A", "Al", "Alp", "Alph", "Alpha"]) {
          yield* play.type(HtmlLocator.role("searchbox", { name: "Search features" }), typed);
        }
        yield* pause;
        expect(listRequests().slice(before)).toEqual([
          { limit: "2", sortBy: "title", sortOrder: "asc", "filter.title.contains": "Alpha" },
        ]);
        yield* play.expect(Locator.text("Alpha SSO login")).toExist();
        yield* play.expect(Locator.text("Beta Webhooks")).toBeAbsent();

        yield* play.type(
          HtmlLocator.role("searchbox", { name: "Search features" }),
          "Nothing like this",
        );
        yield* pause;
        yield* play.expect(Locator.text("No features match")).toExist();
        yield* play.type(
          HtmlLocator.role("searchbox", { name: "Search features" }),
          "Alpha",
        );
        yield* pause;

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

        // A new feature that matches the search shows up at once.
        yield* play.type(
          HtmlLocator.role("searchbox", { name: "Search features" }),
          "Epsilon",
        );
        yield* pause;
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
