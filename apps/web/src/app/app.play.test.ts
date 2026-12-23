// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { getActiveTenantId } from "@/lib/app-client";
import { UiError } from "@/lib/errors";
import { AppRoute } from "@/lib/routes";
import {
  defaultTestSession,
  jsonResponse,
  makeWebTestEnv,
  type AppTestState,
} from "@/testing";
import { App } from "./app";

const sessionUnavailable = new UiError({
  code: "AuthError",
  message: "Session service unavailable.",
});

const twoOrganizations = [
  { id: "org-1", name: "Acme Corp", role: "owner" },
  { id: "org-2", name: "Beta Labs", role: "owner" },
];

const activeOrgName = Locator.text("Beta Labs").pipe(
  Locator.inside(Locator.attr("data-app-status", "true")),
);

const rows = <Row>(row: (index: number) => Row) => Array.from({ length: 30 }, (_, index) => row(index));

const pagedLists: ReadonlyArray<{ readonly url: string; readonly api: Partial<AppTestState> }> = [
  {
    url: "/campaigns",
    api: {
      campaigns: rows((index) => ({
        id: `campaign-${index}`,
        tenantId: "org-1",
        name: `Row ${index}`,
        trigger: "user.signed_up",
        steps: [{ delayMs: 0, subject: "Hi", body: "Welcome" }],
        createdAt: 1_700_000_000_000 - index,
        cancelledAt: null,
      })),
    },
  },
  {
    url: "/automations",
    api: {
      automations: rows((index) => ({
        id: `automation-${index}`,
        tenantId: "org-1",
        name: `Row ${index}`,
        action: "notification",
        intervalMs: 60_000,
        enabled: true,
        nextRunAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000 - index,
      })),
    },
  },
  {
    url: "/email",
    api: {
      emailPreviews: rows((index) => ({
        id: `email-${index}`,
        tenantId: "org-1",
        recipient: `Row ${index}`,
        subject: "Welcome",
        body: "Hello",
        status: "sent" as const,
        providerId: null,
        createdAt: 1_700_000_000_000 - index,
        sentAt: null,
      })),
    },
  },
  {
    url: "/admin",
    api: {
      adminOrganizations: rows((index) => ({
        id: `org-${index}`,
        name: `Row ${index}`,
        slug: `row-${index}`,
        logo: null,
        createdAt: "2026-10-01T10:00:00.000Z",
        metadata: null,
      })),
    },
  },
];

describe("App lists", () => {
  it.effect.each(pagedLists)("$url has a next and a previous page", ({ url, api }) =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({ url, api });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.text("Row 0")).toExist();
        yield* play.expect(Locator.text("Row 29")).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* play.expect(Locator.text("Row 29")).toExist();
        yield* play.expect(Locator.text("Row 0")).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Previous" }));
        yield* play.expect(Locator.text("Row 0")).toExist();
      }).pipe(env.provide);
    }),
  );

  it.effect("opens the roadmap on its first page after paging through the feedback", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/feedback",
        api: {
          feedback: Array.from({ length: 30 }, (_, index) => ({
            id: `fb-${index}`,
            title: `Idea ${index}`,
            description: "",
            status: "planned" as const,
            userId: "user-1",
            createdAt: 1_700_000_000_000 - index,
            voteCount: 0,
          })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* TestClock.adjust("1 second");
        yield* play.expect(Locator.text("Idea 29")).toExist();

        const router = yield* Router.Router;
        yield* router.push(AppRoute.Roadmap());
        yield* TestClock.adjust("1 second");
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Product roadmap" }))
          .toExist();
        yield* play.expect(Locator.text("Idea 0")).toExist();
        expect(env.listRequests("/api/feedback").at(-1)).not.toHaveProperty("cursor");
      }).pipe(env.provide);
    }),
  );

  it.effect.each(["1000", "0", "2.5", "many"])(
    "ignores ?limit=%s, which the API does not take",
    (limit) =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: `/features?limit=${limit}` });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(Locator.text("No features yet")).toExist();
          expect(env.listRequests("/features")).toMatchObject([{ limit: "5" }]);
        }).pipe(env.provide);
      }),
  );

  it.effect("offers every organization in the switcher, not only the first page", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/members",
        api: {
          organizations: Array.from({ length: 150 }, (_, index) => ({
            id: `org-${index + 1}`,
            name: `Organization ${index + 1}`,
            role: "owner",
          })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Switch organization" }),
          "org-150",
        );
        yield* play
          .expect(
            Locator.text("Organization 150").pipe(
              Locator.inside(Locator.attr("data-app-status", "true")),
            ),
          )
          .toExist();
        expect(env.listRequests("/api/organizations")).toEqual([
          { limit: "100" },
          { limit: "100", cursor: "100" },
        ]);
      }).pipe(env.provide);
    }),
  );
});

describe("App session handling", () => {
  it.effect(
    "keeps a signed-in user on their page when a session refetch fails",
    () =>
      Effect.gen(function* () {
        let sessionCalls = 0;
        const env = makeWebTestEnv({
          url: "/settings/profile",
          auth: {
            getSession: () =>
              sessionCalls++ === 0
                ? Effect.succeed(defaultTestSession)
                : Effect.fail(sessionUnavailable),
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.label("Full name")).toExist();

          // Saving the profile invalidates the session, and the refetch fails.
          yield* play.type(HtmlLocator.label("Full name"), "Jordan Updated");
          yield* play.submit(Locator.tag("form"));
          yield* play.expect(Locator.text("Profile updated.")).toExist();
          expect(sessionCalls).toBeGreaterThan(1);

          yield* play
            .expect(Locator.text("Sign in required to access this workspace."))
            .toBeAbsent();
          yield* play.expect(HtmlLocator.label("Full name")).toExist();
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "offers a retry, not sign-in, when the first session load fails",
    () =>
      Effect.gen(function* () {
        let sessionCalls = 0;
        const env = makeWebTestEnv({
          url: "/settings/profile",
          auth: {
            getSession: () =>
              sessionCalls++ === 0
                ? Effect.fail(sessionUnavailable)
                : Effect.succeed(defaultTestSession),
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(Locator.text("Session service unavailable."))
            .toExist();
          yield* play
            .expect(Locator.text("Sign in required to access this workspace."))
            .toBeAbsent();

          yield* play.click(HtmlLocator.role("button", { name: "Retry" }));
          yield* play.expect(HtmlLocator.label("Full name")).toExist();
          expect(sessionCalls).toBe(2);
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "reopens a tenant page in the organization the session last selected",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/settings/members",
          api: { organizations: twoOrganizations },
          auth: {
            getSession: () =>
              Effect.succeed({
                ...defaultTestSession,
                session: {
                  ...defaultTestSession.session,
                  activeOrganizationId: "org-2",
                },
              }),
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(activeOrgName).toExist();
          expect(getActiveTenantId()).toBe("org-2");
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "remembers an organization picked on a tenant page in the session",
    () =>
      Effect.gen(function* () {
        const activated: Array<string> = [];
        const env = makeWebTestEnv({
          url: "/settings/members",
          api: { organizations: twoOrganizations },
          auth: {
            setActiveOrganization: (organizationId) =>
              Effect.sync(() => {
                activated.push(organizationId);
              }),
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.change(
            HtmlLocator.role("combobox", { name: "Switch organization" }),
            "org-2",
          );
          yield* play.expect(activeOrgName).toExist();
          expect(activated).toEqual(["org-2"]);
        }).pipe(env.provide);
      }),
  );

  it.effect("switches the organization of this tab when the session cannot remember it", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/members",
        api: { organizations: twoOrganizations },
        auth: {
          setActiveOrganization: () =>
            Effect.fail(new UiError({ code: "NoAnswer", message: "No connection." })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Switch organization" }),
          "org-2",
        );
        yield* play.expect(activeOrgName).toExist();
        yield* play.expect(Locator.text("Your choice was not saved")).toExist();
        yield* play.expect(Locator.text("No connection.")).toExist();
      }).pipe(env.provide);
    }),
  );

  it.effect("sends feedback from any signed-in page", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({ url: "/settings/profile" });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Send feedback" }));
        yield* play.type(
          HtmlLocator.role("textbox", { name: "Feedback message" }),
          "The save button is hard to find.",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Submit report" }));

        yield* play.expect(Locator.text("Feedback sent")).toExist();
        expect(env.state.feedbackReports).toMatchObject([
          { message: "The save button is hard to find." },
        ]);
      }).pipe(env.provide);
    }),
  );

  it.effect.each([
    {
      result: { delivered: 3, failed: 0, emailsSent: 2 },
      shown: "Events delivered: 3. Emails sent: 2.",
    },
    {
      result: { delivered: 1, failed: 2, emailsSent: 0 },
      shown: "Events that failed: 2",
    },
  ])("says what draining the outbox did: $shown", ({ result, shown }) =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/audit",
        customResponder: ({ pathname }) =>
          pathname.endsWith("/jobs/drain")
            ? jsonResponse(result)
            : new Response(null, { status: 418 }),
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Drain pending jobs" }));
        yield* play.expect(Locator.text(shown)).toExist();
      }).pipe(env.provide);
    }),
  );
});
