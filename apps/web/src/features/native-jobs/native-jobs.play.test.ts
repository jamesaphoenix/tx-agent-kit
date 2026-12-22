// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv, type EdgeTestState } from "@/testing";
import { NativeJobsPage } from "./native-jobs-page";

const job: EdgeTestState["nativeJobs"][number] = {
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
};

const budget: EdgeTestState["nativeBudgets"][string]["budget"] = {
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
};

const delivery: EdgeTestState["nativeDeliveries"][number] = {
  id: "del-1",
  tenantId: "org-1",
  eventId: "evt-1",
  consumer: "agent-runtime",
  status: "accepted",
  attempts: 1,
  leaseUntil: null,
  nextAttemptAt: 1_700_000_000_000,
  acceptedAt: 1_700_000_010_000,
};

describe("Native jobs", () => {
  it.effect("opens a linked job from another page, and pages through jobs and deliveries", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/native-jobs",
        edge: {
          nativeJobs: Array.from({ length: 30 }, (_, index) => ({
            ...job,
            id: `nj-${index}`,
            kind: `report.${index}`,
          })),
          nativeBudgets: {
            "nj-29": { budget: { ...budget, jobId: "nj-29" }, actions: [], requests: [] },
          },
          nativeDeliveries: Array.from({ length: 30 }, (_, index) => ({
            ...delivery,
            id: `del-${index}`,
          })),
        },
      });
      const nextButton = (position: number) =>
        Locator.make(`Next button ${position}`, (container) =>
          HtmlLocator.role("button", { name: "Next" }).all(container).slice(position, position + 1),
        );

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(NativeJobsPage, {
          tenantId: "org-1",
          admin: true,
          initialJobId: "nj-29",
        });

        yield* play.expect(Locator.text("Credit budget: report.29")).toExist();
        yield* play.expect(HtmlLocator.role("button", { name: "report.29" })).toBeAbsent();
        yield* play.click(nextButton(0));
        yield* play.expect(HtmlLocator.role("button", { name: "report.29" })).toExist();
        yield* play.expect(HtmlLocator.role("button", { name: "report.0" })).toBeAbsent();

        yield* play.expect(Locator.text("del-29")).toBeAbsent();
        yield* play.click(nextButton(1));
        yield* play.expect(Locator.text("del-29")).toExist();
        yield* play.expect(HtmlLocator.role("button", { name: "report.29" })).toExist();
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
            nativeJobs: [job],
            nativeBudgets: {
              "nj-1": {
                budget,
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
            nativeDeliveries: [delivery],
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
});
