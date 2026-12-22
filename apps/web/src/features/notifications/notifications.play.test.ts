// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { NotificationsPage } from "./notifications-page";

describe("Notifications", () => {
  it.effect("NotificationsPage pages through the feed and counts every unread one", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/notifications",
        edge: {
          notifications: Array.from({ length: 30 }, (_, index) => ({
            id: `notif-${index}`,
            tenantId: "org-1",
            userId: "user-1",
            title: `Notice ${index}`,
            readAt: index === 0 ? 1_700_000_000_000 : null,
            createdAt: 1_700_000_000_000 - index,
          })),
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(NotificationsPage, { tenantId: "org-1" });
        yield* play.expect(Locator.text("29 unread notifications.")).toExist();
        yield* play.expect(Locator.text("Notice 0")).toExist();
        yield* play.expect(Locator.text("Notice 29")).toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* play.expect(Locator.text("Notice 29")).toExist();
        yield* play.expect(Locator.text("29 unread notifications.")).toExist();

        yield* play.click(
          Locator.make("first Mark read button", (container) =>
            HtmlLocator.role("button", { name: "Mark read" }).all(container).slice(0, 1),
          ),
        );
        yield* play.expect(Locator.text("28 unread notifications.")).toExist();
        yield* play.expect(Locator.text("Notice 29")).toExist();
      }).pipe(env.provide);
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
});
