// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { SendFeedbackDialog } from "@/components/app/send-feedback-dialog";
import { AdminFeedbackPage } from "@/pages/admin-feedback";
import { EmailFeedbackPage } from "@/pages/email-feedback";
import { makeWebTestEnv } from "@/testing";

interface WindowWithPostHog extends Window {
  posthog?: {
    get_session_replay_url?: () => string;
  };
}

describe("Feedback Growth Hub UI pages and dialog", () => {
  it.effect(
    "AdminFeedbackPage renders KPIs, response rates, rankings, filters, PII redaction, and inline triage",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/admin/feedback",
          edge: {
            adminFeedbackSummary: {
              app: "tx-agent-kit",
              since: "30d",
              generatedAt: "2026-10-20T12:00:00.000Z",
              totals: {
                totalItems: 2,
                untriagedCount: 1,
                byStatus: { new: 1, reviewed: 1, resolved: 0, ignored: 0 },
                bySentiment: { positive: 0, neutral: 1, negative: 1 },
                bySource: [
                  { source: "feature_request", count: 1, untriagedCount: 0 },
                  { source: "support_report", count: 1, untriagedCount: 1 },
                  { source: "email_exit", count: 0, untriagedCount: 0 },
                  { source: "stripe_cancel", count: 0, untriagedCount: 0 },
                ],
              },
              responseRates: [
                {
                  channel: "stripe_cancellation",
                  label: "Stripe cancellation survey",
                  asked: 10,
                  answered: 6,
                  ratePercent: 60,
                },
              ],
              topReasons: [{ source: "support_report", category: "bug", count: 1 }],
              highlights: { latestNegative: [] },
            },
            adminFeedbackRankings: {
              app: "tx-agent-kit",
              kind: "ratings",
              since: "30d",
              totalVotes: 4,
              items: [
                {
                  key: "ai_output:draft-email",
                  label: "ai_output / draft-email",
                  votes: 4,
                  averageRating: 4.5,
                  positiveRatePercent: 75,
                  distribution: { "1": 0, "2": 1, "3": 0, "4": 0, "5": 3 },
                  reasonTags: { accurate: 3 },
                  recentVotes7d: 4,
                  recentAverage7d: 4.5,
                },
              ],
            },
            adminFeedbackItems: [
              {
                id: "rep-1",
                app: "tx-agent-kit",
                source: "support_report",
                createdAt: "2026-10-20T10:00:00.000Z",
                updatedAt: "2026-10-20T10:00:00.000Z",
                status: "new",
                triageNote: null,
                linearIssueUrl: null,
                actorRole: "user",
                actorEmail: "alice@example.com",
                actorName: "Alice Founder",
                rating: null,
                sentiment: "negative",
                category: "bug",
                summary: "[bug] Billing modal clipped on mobile",
                details: "Cannot reach submit button on 390px screen.",
                context: { route: "/billing" },
              },
              {
                id: "req-1",
                app: "tx-agent-kit",
                source: "feature_request",
                createdAt: "2026-10-18T10:00:00.000Z",
                updatedAt: "2026-10-18T10:00:00.000Z",
                status: "reviewed",
                triageNote: null,
                linearIssueUrl: null,
                actorRole: "user",
                actorEmail: "bob@example.com",
                actorName: "Bob User",
                rating: null,
                sentiment: "neutral",
                category: "planned",
                summary: "Add SAML SSO",
                details: "Enterprise SAML support.",
                context: { voteCount: 8 },
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(AdminFeedbackPage, {
            systemAdmin: true,
          });

          // KPI strip, response-rate scorecard, and rankings table render.
          yield* play.expect(Locator.text("Stripe cancellation survey")).toExist();
          yield* play.expect(Locator.text("60%")).toExist();
          yield* play.expect(Locator.text("ai_output / draft-email")).toExist();
          yield* play.expect(Locator.text("4.5 / 5")).toExist();
          yield* play
            .expect(Locator.text("[bug] Billing modal clipped on mobile"))
            .toExist();
          yield* play.expect(Locator.text("Add SAML SSO")).toExist();

          // Filter by source narrows list to support reports only.
          yield* play.change(
            HtmlLocator.role("combobox", { name: "Filter by source" }),
            "support_report",
          );
          yield* play
            .expect(Locator.text("[bug] Billing modal clipped on mobile"))
            .toExist();
          expect(play.root.text()).not.toContain("Add SAML SSO");

          // Inline triage updates status, triageNote, and linearIssueUrl.
          yield* play.change(
            HtmlLocator.role("combobox", { name: "Triage status for rep-1" }),
            "resolved",
          );
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Triage note for rep-1" }),
            "Fixed modal scrolling",
          );
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Linear issue URL for rep-1" }),
            "https://linear.app/jud/issue/JUD-99",
          );
          yield* play.click(
            HtmlLocator.role("button", { name: "Save triage for rep-1" }),
          );

          expect(env.state.adminFeedbackItems[0]?.status).toBe("resolved");
          expect(env.state.adminFeedbackItems[0]?.triageNote).toBe(
            "Fixed modal scrolling",
          );
          expect(env.state.adminFeedbackItems[0]?.linearIssueUrl).toBe(
            "https://linear.app/jud/issue/JUD-99",
          );

          // Toggling Redact PII requests redactPii=true and masks actor email.
          yield* play.click(HtmlLocator.role("switch", { name: "Redact PII" }));
          yield* play.expect(Locator.text("a***@example.com")).toExist();
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "AdminFeedbackPage gates non-systemAdmin users without querying admin endpoints",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/admin/feedback" });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(AdminFeedbackPage, {
            systemAdmin: false,
          });
          yield* play
            .expect(Locator.text("Administrator access required"))
            .toExist();
          expect(
            env.requests.some((r) => r.pathname.startsWith("/api/admin/feedback")),
          ).toBe(false);
        }).pipe(env.provide);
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
        const win = window as WindowWithPostHog;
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
