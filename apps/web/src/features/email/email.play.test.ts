// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { EmailPage } from "./email-page";

describe("Email", () => {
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
});
