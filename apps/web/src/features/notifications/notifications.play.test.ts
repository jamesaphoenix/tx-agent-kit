// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { NotificationsPage } from "./notifications-page";

describe("Notifications", () => {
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
});
