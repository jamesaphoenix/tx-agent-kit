// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { SendFeedbackDialog } from "./components/send-feedback-dialog";
import { EmailFeedbackPage } from "./email-feedback-page";
import { FeedbackPage } from "./feedback-page";

interface WindowWithPostHog extends Window {
  posthog?: {
    get_session_replay_url?: () => string;
  };
}

describe("Feedback", () => {
  it.effect("FeedbackPage submits, votes, comments, and moderates posts", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/feedback-admin",
        edge: {
          feedback: [
            {
              id: "fb-1",
              title: "Public API webhooks",
              description: "Notify external systems when events settle.",
              status: "planned",
              userId: "user-1",
              createdAt: 1_700_000_000_000,
              voteCount: 4,
            },
          ],
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(FeedbackPage, {
          roadmap: false,
          embedded: true,
        });

        yield* play.expect(Locator.text("Public API webhooks")).toExist();

        // Vote on existing item.
        yield* play.click(
          HtmlLocator.role("button", { name: "Vote for Public API webhooks" }),
        );

        // Moderate status.
        yield* play.change(
          HtmlLocator.role("combobox", {
            name: "Status of Public API webhooks",
          }),
          "in_progress",
        );
        expect(env.state.feedback[0]?.status).toBe("in_progress");

        // Open discussion and add comment.
        yield* play.click(HtmlLocator.role("button", { name: "Comments" }));
        yield* play.type(
          HtmlLocator.role("textbox", { name: "Comment" }),
          "Shipping this sprint.",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Add comment" }));
        yield* play.expect(Locator.text("Shipping this sprint.")).toExist();

        // Submit new feedback post.
        yield* play.type(
          HtmlLocator.role("textbox", { name: "Feedback title" }),
          "CLI JSON output",
        );
        yield* play.type(
          HtmlLocator.role("textbox", { name: "Feedback description" }),
          "Support --json across all commands.",
        );
        yield* play.click(
          HtmlLocator.role("button", { name: "Submit feedback" }),
        );
        yield* play.expect(Locator.text("CLI JSON output")).toExist();
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "FeedbackPage and Roadmap skip /api/feedback/access for anonymous visitors (zero 401 requests)",
    () =>
      Effect.gen(function* () {
        for (const roadmap of [false, true]) {
          const env = makeWebTestEnv({
            url: roadmap ? "/roadmap" : "/feedback",
            auth: {
              getSession: () => Effect.succeed(null),
            },
            edge: {
              feedback: [
                {
                  id: "fb-pub-1",
                  title: "Public Roadmap Item",
                  description: "Visible without signing in.",
                  status: "planned",
                  userId: "user-1",
                  createdAt: 1_700_000_000_000,
                  voteCount: 7,
                },
              ],
            },
          });

          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(FeedbackPage, {
              roadmap,
              embedded: false,
            });

            yield* play.expect(Locator.text("Public Roadmap Item")).toExist();
            expect(
              env.requests.some((r) => r.pathname === "/api/feedback/access"),
            ).toBe(false);
          }).pipe(env.provide);
        }
      }),
  );

  it.effect(
    "EmailFeedbackPage auto-records clicked reason from URL and submits optional details",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/email/feedback?token=valid-tok&reason=too_expensive",
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EmailFeedbackPage, {
            token: "valid-tok",
            initialReason: "too_expensive",
          });

          yield* play.expect(Locator.text("Thanks for your feedback")).toExist();
          expect(env.state.emailFeedbackSubmissions[0]).toEqual({
            token: "valid-tok",
            reason: "too_expensive",
            details: null,
          });

          yield* play.type(
            HtmlLocator.role("textbox", { name: "Additional feedback details" }),
            "A smaller starter tier would work for us.",
          );
          yield* play.click(
            HtmlLocator.role("button", { name: "Save details" }),
          );

          expect(env.state.emailFeedbackSubmissions.at(-1)).toEqual({
            token: "valid-tok",
            reason: "too_expensive",
            details: "A smaller starter tier would work for us.",
          });
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "EmailFeedbackPage shows a clear error when token is missing",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/email/feedback" });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EmailFeedbackPage, {});
          yield* play.expect(Locator.text("Invalid feedback link")).toExist();
          expect(
            env.requests.some((r) => r.pathname === "/v1/email/feedback"),
          ).toBe(false);
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "SendFeedbackDialog submits in-app report with route, viewport, and optional PostHog replay URL",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/dashboard" });
        const win: WindowWithPostHog = window;
        const prevPostHog = win.posthog;
        win.posthog = {
          get_session_replay_url: () => "https://eu.posthog.com/replay/abc",
        };

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(SendFeedbackDialog, {
              compact: true,
            });

            yield* play.click(
              HtmlLocator.role("button", { name: "Send feedback" }),
            );
            yield* play.change(
              HtmlLocator.role("combobox", { name: "Feedback category" }),
              "bug",
            );
            yield* play.type(
              HtmlLocator.role("textbox", { name: "Feedback message" }),
              "Filter dropdown overlaps footer.",
            );
            yield* play.click(
              HtmlLocator.role("button", { name: "Submit report" }),
            );

            expect(env.state.feedbackReports).toHaveLength(1);
            expect(env.state.feedbackReports[0]).toMatchObject({
              category: "bug",
              message: "Filter dropdown overlaps footer.",
              posthogReplayUrl: "https://eu.posthog.com/replay/abc",
            });
            expect(env.state.feedbackReports[0]?.viewport).toMatch(/^\d+x\d+$/);
          }).pipe(env.provide);
        } finally {
          if (prevPostHog === undefined) delete win.posthog;
          else win.posthog = prevPostHog;
        }
      }),
  );
});
