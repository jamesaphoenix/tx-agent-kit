// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { AuditPage } from "./audit-page";

describe("Audit", () => {
  it.effect("AuditPage pages and filters outbox events on the server, and drains the queue", () =>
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
            {
              id: "job-3",
              tenantId: "org-1",
              type: "feature.created",
              payload: { title: "Dark mode" },
              traceContext: null,
              createdAt: 1_700_000_300_000,
              publishedAt: 1_700_000_305_000,
            },
          ],
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AuditPage, {
          tenantId: "org-1",
          admin: true,
          pageSize: 2,
        });

        yield* play.expect(Locator.text("feature.created")).toExist();
        yield* play.expect(Locator.text("credit.reserved")).toExist();
        yield* play.expect(Locator.text("organization.created")).toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* TestClock.adjust("1 second");
        yield* play.expect(Locator.text("organization.created")).toExist();
        yield* play.expect(Locator.text("feature.created")).toBeAbsent();
        expect(env.listRequests("/jobs").at(-1)).toMatchObject({ limit: "2", cursor: "2" });

        yield* play.change(
          HtmlLocator.role("combobox", { name: "Filter event status" }),
          "pending",
        );
        yield* TestClock.adjust("1 second");
        yield* play.expect(Locator.text("credit.reserved")).toExist();
        yield* play.expect(Locator.text("organization.created")).toBeAbsent();
        expect(env.listRequests("/jobs").at(-1)).toEqual({
          limit: "2",
          sortBy: "createdAt",
          sortOrder: "desc",
          "filter.publishedAt.isNull": "true",
        });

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
});
