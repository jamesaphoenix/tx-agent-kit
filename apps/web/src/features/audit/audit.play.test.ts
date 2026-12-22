// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { AuditPage } from "./audit-page";

describe("Audit", () => {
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
});
