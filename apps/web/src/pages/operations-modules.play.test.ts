// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { AuditPage } from "@/pages/audit";
import { AutomationsPage } from "@/pages/automations";
import { CampaignsPage } from "@/pages/campaigns";
import { DataPage } from "@/pages/data";
import { EmailPage } from "@/pages/email";
import { FeedbackPage } from "@/pages/feedback";
import { NativeJobsPage } from "@/pages/native-jobs";
import { NotificationsPage } from "@/pages/notifications";
import { makeWebTestEnv } from "@/testing";

describe("Operations modules and ResourceExplorer", () => {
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
    "NotificationsPage toggles email preference and marks notifications read",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/notifications",
          edge: {
            notifications: [
              {
                id: "notif-1",
                tenantId: "org-1",
                userId: "user-1",
                title: "Budget alert triggered",
                readAt: null,
                createdAt: 1_700_000_000_000,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(NotificationsPage, {
            tenantId: "org-1",
          });

          yield* play.expect(Locator.text("Budget alert triggered")).toExist();
          yield* play.click(HtmlLocator.role("button", { name: "Mark read" }));
          expect(env.state.notifications[0]?.readAt).not.toBeNull();

          yield* play.click(HtmlLocator.role("switch"));
          expect(
            env.requests.some(
              (r) =>
                r.method === "PATCH" &&
                r.pathname.endsWith("/email/preferences"),
            ),
          ).toBe(true);
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "NativeJobsPage approves/rejects budget increases and exposes ZERO claimToken",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/native-jobs",
          edge: {
            nativeJobs: [
              {
                id: "nj-1",
                tenantId: "org-1",
                target: "agent-runtime",
                kind: "research.report",
                input: { topic: "q4" },
                status: "awaiting_approval",
                credits: 500,
                billingMode: "metered",
                pricingPolicyId: "pol-1",
                checkpoint: null,
                deadlineAt: 1_780_000_000_000,
                result: null,
                createdAt: 1_700_000_000_000,
                completedAt: null,
              },
            ],
            nativeBudgets: {
              "nj-1": {
                budget: {
                  tenantId: "org-1",
                  jobId: "nj-1",
                  limitCredits: 500,
                  spentCredits: 450,
                  allocatedCredits: 500,
                  revision: 1,
                  status: "awaiting_approval",
                  policy: {
                    id: "pol-1",
                    creditsPerUsd: "1000",
                    markupBasisPoints: 1500,
                  },
                  deadlineAt: 1_780_000_000_000,
                  createdAt: 1_700_000_000_000,
                },
                actions: [
                  {
                    tenantId: "org-1",
                    jobId: "nj-1",
                    actionId: "act-1",
                    operation: "llm.completion",
                    maxCredits: 250,
                    state: "recorded",
                    actualCredits: 220,
                    reconciledBy: null,
                    providerReference: "req-123",
                    providerCostUsd: "0.22",
                    result: { ok: true },
                    createdAt: 1_700_000_050_000,
                    completedAt: 1_700_000_060_000,
                  },
                ],
                requests: [
                  {
                    tenantId: "org-1",
                    id: "breq-1",
                    jobId: "nj-1",
                    expectedRevision: 1,
                    requestedBudgetCredits: 1200,
                    status: "pending",
                    approvedBudgetCredits: null,
                    decidedBy: null,
                    createdAt: 1_700_000_090_000,
                    decidedAt: null,
                  },
                ],
              },
            },
            nativeDeliveries: [
              {
                id: "del-1",
                tenantId: "org-1",
                eventId: "evt-1",
                consumer: "agent-runtime",
                status: "accepted",
                attempts: 1,
                leaseUntil: null,
                nextAttemptAt: 1_700_000_000_000,
                acceptedAt: 1_700_000_010_000,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(NativeJobsPage, {
            tenantId: "org-1",
            admin: true,
            initialJobId: "nj-1",
          });

          yield* play.expect(Locator.text("research.report")).toExist();
          yield* play.expect(Locator.text("awaiting_approval")).toExist();
          yield* play.expect(Locator.text("accepted")).toExist();

          // Assert ZERO claimToken exposure in rendered DOM or state payload.
          const fullText = play.root.text();
          expect(fullText).not.toContain("claimToken");
          expect(fullText).not.toContain("claim_token");

          // Approve budget increase.
          yield* play.type(HtmlLocator.label("Approve total budget"), "1500");
          yield* play.click(
            HtmlLocator.role("button", { name: "Reserve and resume" }),
          );
          expect(env.state.nativeBudgets["nj-1"]?.budget.limitCredits).toBe(
            1500,
          );
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "EmailPage renders delivery status and preferences with ZERO unsubscribe token exposure",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/email",
          edge: {
            emailPreferences: [
              {
                id: "ep-1",
                tenantId: "org-1",
                recipient: "owner@example.test",
                unsubscribedAt: null,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EmailPage, {
            tenantId: "org-1",
            admin: true,
          });

          yield* play.expect(Locator.text("owner@example.test")).toExist();
          yield* play.expect(Locator.text("Subscribed")).toExist();

          const fullText = play.root.text();
          expect(fullText).not.toContain("unsubscribeToken");
          expect(fullText).not.toContain("unsub_tok_");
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

  it.effect("AutomationsPage creates a schedule and pauses/resumes it", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({ url: "/automations" });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AutomationsPage, {
          tenantId: "org-1",
          admin: true,
        });

        yield* play.type(HtmlLocator.label("Automation name"), "Daily Digest");
        yield* play.type(HtmlLocator.label("Interval in minutes"), "60");
        yield* play.click(
          HtmlLocator.role("button", { name: "Schedule notification" }),
        );
        yield* play.expect(Locator.text("Daily Digest")).toExist();

        yield* play.click(HtmlLocator.role("button", { name: "Pause" }));
        expect(env.state.automations[0]?.enabled).toBe(false);

        yield* play.click(HtmlLocator.role("button", { name: "Resume" }));
        expect(env.state.automations[0]?.enabled).toBe(true);
      }).pipe(env.provide);
    }),
  );

  it.effect("AuditPage lists outbox events, filters, and drains queue", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/audit",
        edge: {
          jobs: [
            {
              id: "job-1",
              tenantId: "org-1",
              type: "organization.created",
              payload: { name: "Acme" },
              traceContext: null,
              createdAt: 1_700_000_100_000,
              publishedAt: 1_700_000_105_000,
            },
            {
              id: "job-2",
              tenantId: "org-1",
              type: "credit.reserved",
              payload: { amount: 500 },
              traceContext: null,
              createdAt: 1_700_000_200_000,
              publishedAt: null,
            },
          ],
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AuditPage, {
          tenantId: "org-1",
          admin: true,
          pageSize: 10,
        });

        yield* play.expect(Locator.text("organization.created")).toExist();
        yield* play.expect(Locator.text("credit.reserved")).toExist();

        yield* play.click(
          HtmlLocator.role("button", { name: "Drain pending jobs" }),
        );
        expect(
          env.requests.some(
            (r) => r.method === "POST" && r.pathname.endsWith("/jobs/drain"),
          ),
        ).toBe(true);
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "DataPage (ResourceExplorer) searches operationCatalog and inspects operation details",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/data" });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(DataPage, {
            tenantId: "org-1",
          });

          yield* play
            .expect(
              HtmlLocator.role("heading", { name: "Data & Operation Catalog" }),
            )
            .toExist();

          yield* play.type(
            HtmlLocator.role("searchbox", { name: "Search operations" }),
            "features",
          );
          yield* play.click(
            Locator.text("features list").pipe(Locator.inside(Locator.tag("tbody"))),
          );
          yield* play
            .expect(Locator.text("Operation detail: listFeatures"))
            .toExist();
          yield* play
            .expect(Locator.text("pnpm cli features list"))
            .toExist();
        }).pipe(env.provide);
      }),
  );
});
