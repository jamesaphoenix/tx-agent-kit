// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { DashboardPage } from "./dashboard-page";

describe("DashboardPage", () => {
  it.effect("counts every member and asks only for the rows it shows", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        edge: {
          members: Array.from({ length: 150 }, (_, index) => ({
            id: `mem-${index}`,
            organizationId: "org-1",
            userId: `user-${index}`,
            role: "member",
            createdAt: "2026-10-01T10:00:00.000Z",
            name: `Person ${index}`,
            email: `person-${index}@example.test`,
          })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(DashboardPage, {
          tenantId: "org-1",
          workspaceName: "Acme Corp",
          admin: true,
        });
        yield* play.expect(Locator.text("150 members")).toExist();
        yield* play.expect(Locator.text("Person 4")).toExist();
        yield* play.expect(Locator.text("Person 5")).toBeAbsent();
        expect(env.listRequests("/members")).toEqual([{ limit: "5", includeTotal: "true" }]);
        expect(env.listRequests("/credits/ledger")).toEqual([{ limit: "6" }]);
      }).pipe(env.provide);
    }),
  );
});
