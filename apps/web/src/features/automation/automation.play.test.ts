// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { AutomationsPage } from "./automation-page";

describe("Automations", () => {
  it.effect("AutomationsPage opens the runs of each automation on their first page", () =>
    Effect.gen(function* () {
      const automation = {
        tenantId: "org-1",
        action: "notification",
        intervalMs: 60_000,
        enabled: true,
        nextRunAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
      };
      const run = { tenantId: "org-1", createdAt: 1_700_000_000_000 };
      const env = makeWebTestEnv({
        url: "/automations",
        edge: {
          automations: [
            { ...automation, id: "auto-1", name: "Hourly" },
            { ...automation, id: "auto-2", name: "Daily" },
          ],
          automationRuns: {
            "auto-1": Array.from({ length: 30 }, (_, index) => ({
              ...run,
              id: `hourly-${index}`,
              automationId: "auto-1",
              status: `hourly run ${index}`,
            })),
            "auto-2": [
              { ...run, id: "daily-0", automationId: "auto-2", status: "daily run" },
            ],
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AutomationsPage, { tenantId: "org-1", admin: true });
        const historyOf = (position: number) =>
          Locator.make(`Run history button ${position}`, (container) =>
            HtmlLocator.role("button", { name: "Run history" })
              .all(container)
              .slice(position, position + 1),
          );

        yield* play.click(historyOf(0));
        yield* play.expect(Locator.text("hourly run 0")).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* play.expect(Locator.text("hourly run 29")).toExist();

        // Only the other automation still has a "Run history" button.
        yield* play.click(historyOf(0));
        yield* play.expect(Locator.text("daily run")).toExist();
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
});
