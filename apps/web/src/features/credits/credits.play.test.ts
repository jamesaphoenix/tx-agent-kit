// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { CreditsPage } from "./credits-page";

describe("CreditsPage", () => {
  it.effect(
    "shows the balance and usage, pages and filters the ledger on the server, and saves the spend cap",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/credits",
          billing: {
            creditAccount: {
              tenantId: "org-1",
              balance: 4_500,
              frozen: false,
              spendCap: 10_000,
              createdAt: 1_700_000_000_000,
              usedCredits: 12_345,
            },
            creditLedger: [
              {
                id: "led-1",
                tenantId: "org-1",
                kind: "grant",
                amount: 5000,
                reference: "starter-grant",
                createdAt: 1_700_000_100_000,
              },
              {
                id: "led-2",
                tenantId: "org-1",
                kind: "settle",
                amount: -300,
                reference: "render-job-1",
                createdAt: 1_700_000_200_000,
              },
              {
                id: "led-3",
                tenantId: "org-1",
                kind: "settle",
                amount: -200,
                reference: "agent-run-2",
                createdAt: 1_700_000_300_000,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(CreditsPage, {
            tenantId: "org-1",
            admin: true,
            pageSize: 2,
          });

          yield* play.expect(Locator.text("4,500")).toExist();
          // The server's sum of all usage, not of the rows on a page.
          yield* play.expect(Locator.text("12,345")).toExist();
          yield* play.expect(Locator.text("agent-run-2")).toExist();
          yield* play.expect(Locator.text("render-job-1")).toExist();
          yield* play.expect(Locator.text("starter-grant")).toBeAbsent();

          yield* play.click(HtmlLocator.role("button", { name: "Next" }));
          yield* TestClock.adjust("1 second");
          yield* play.expect(Locator.text("starter-grant")).toExist();
          yield* play.expect(Locator.text("agent-run-2")).toBeAbsent();
          expect(env.listRequests("/credits/ledger").at(-1)).toMatchObject({
            limit: "2",
            cursor: "2",
          });

          yield* play.change(
            HtmlLocator.role("combobox", { name: "Filter ledger kind" }),
            "settle",
          );
          yield* TestClock.adjust("1 second");
          yield* play.expect(Locator.text("agent-run-2")).toExist();
          yield* play.expect(Locator.text("starter-grant")).toBeAbsent();
          expect(env.listRequests("/credits/ledger").at(-1)).toEqual({
            limit: "2",
            sortBy: "createdAt",
            sortOrder: "desc",
            "filter.kind.eq": "settle",
          });

          // Save a new monthly spend cap.
          yield* play.type(HtmlLocator.label("Monthly credit cap"), "25000");
          yield* play.click(
            HtmlLocator.role("button", { name: "Save spending cap" }),
          );
          expect(env.billing.creditAccount.spendCap).toBe(25_000);
        }).pipe(env.provide);
      }),
  );

  it.effect("tells members that the credits of their account are frozen", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/credits",
        billing: {
          creditAccount: {
            tenantId: "org-1",
            balance: 0,
            frozen: true,
            spendCap: null,
            createdAt: 1_700_000_000_000,
            usedCredits: 80,
          },
        },
      });
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CreditsPage, {
          tenantId: "org-1",
          admin: false,
        });
        yield* play.expect(Locator.text("Credits frozen")).toExist();
      }).pipe(env.provide);
    }),
  );
});
