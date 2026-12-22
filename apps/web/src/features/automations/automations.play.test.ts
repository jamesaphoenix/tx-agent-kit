// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { AutomationsPage } from "./automations-page";

describe("Automations", () => {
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
});
