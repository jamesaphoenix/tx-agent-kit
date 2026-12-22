// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { AdminFeedbackPage } from "./admin-feedback-page";

const reports = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `rep-${index}`,
    app: "tx-agent-kit",
    source: "support_report" as const,
    createdAt: "2026-10-10T10:00:00.000Z",
    updatedAt: "2026-10-10T10:00:00.000Z",
    status: "new" as const,
    triageNote: null,
    linearIssueUrl: null,
    actorRole: "user" as const,
    actorEmail: null,
    actorName: null,
    rating: null,
    sentiment: "neutral" as const,
    category: null,
    summary: `Report ${index}`,
    details: null,
    context: {},
  }));

describe("Admin", () => {
  it.effect("AdminFeedbackPage pages through the inbox and searches once typing stops", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/admin/feedback",
        edge: { adminFeedbackItems: reports(120) },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AdminFeedbackPage, { systemAdmin: true });
        const turnPage = (name: "Next" | "Previous") =>
          play
            .click(HtmlLocator.role("button", { name }))
            .pipe(Effect.andThen(TestClock.adjust("1 second")));

        yield* play.expect(Locator.text("Report 0")).toExist();
        yield* turnPage("Next");
        yield* play.expect(Locator.text("Report 50")).toExist();
        yield* turnPage("Next");
        yield* play.expect(Locator.text("Report 119")).toExist();
        yield* turnPage("Previous");
        yield* play.expect(Locator.text("Report 50")).toExist();
        yield* play.expect(Locator.text("Report 119")).toBeAbsent();

        for (const typed of ["report 11", "report 119"]) {
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Search feedback items" }),
            typed,
          );
        }
        yield* TestClock.adjust("1 second");
        yield* play.expect(Locator.text("Report 119")).toExist();
        const filters = { since: "30d", redactPii: "false" };
        expect(env.listRequests("/feedback/items")).toEqual([
          filters,
          { ...filters, cursor: "50" },
          { ...filters, cursor: "100" },
          { ...filters, q: "report 119" },
        ]);
      }).pipe(env.provide);
    }),
  );

  it.effect("AdminFeedbackPage leads back from a page that triage emptied", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/admin/feedback",
        edge: { adminFeedbackItems: reports(51) },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AdminFeedbackPage, {
          systemAdmin: true,
          initialStatus: "new",
        });
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* TestClock.adjust("1 second");
        yield* play.change(
          HtmlLocator.role("combobox", { name: "Triage status for rep-50" }),
          "resolved",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Save triage for rep-50" }));
        yield* play.expect(Locator.text("No matching feedback items")).toExist();

        yield* play.click(HtmlLocator.role("button", { name: "Previous" }));
        yield* TestClock.adjust("1 second");
        yield* play.expect(Locator.text("Report 0")).toExist();
      }).pipe(env.provide);
    }),
  );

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
          yield* TestClock.adjust("1 second");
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
          yield* TestClock.adjust("1 second");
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
});
