// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestConsole } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { SettingsApiKeysPage } from "@/features/api-keys/api-keys-page";
import { AppRoute } from "@/lib/routes";
import { makeWebTestEnv } from "@/testing";
import { vi } from "vitest";
import { App } from "./app";

describe("Settings routes", () => {
  it.effect(
    "SettingsApiKeysPage at /settings/api-keys creates a key, reveals secret once, and revokes via AlertDialog",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/settings/api-keys",
        });

        yield* Effect.gen(function* () {
          // Verify full App routing mounts SettingsApiKeysPage at /settings/api-keys
          // with strictly ONE <nav aria-label="Settings sections"> bar.
          const appPlay = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* appPlay
            .expect(HtmlLocator.role("heading", { name: "API keys" }))
            .toExist();
          yield* appPlay
            .expect(
              HtmlLocator.role("navigation", { name: "Settings sections" }),
            )
            .toHaveCount(1);
          expect(
            Locator.attr("aria-label", "Settings sections").all(
              appPlay.root.container,
            ),
          ).toHaveLength(1);
        }).pipe(env.provide);

        // Verify /settings/organization and /settings/mcp via full App also render strictly ONE Settings nav bar.
        for (const [settingsUrl, expectedHeading] of [
          ["/settings/organization", "Organization settings"],
          ["/settings/mcp", "MCP connection"],
        ] as const) {
          const settingsEnv = makeWebTestEnv({ url: settingsUrl });
          yield* Effect.gen(function* () {
            const appPlay = yield* HtmlPlay.make(App, Router.props(AppRoute));
            yield* appPlay
              .expect(HtmlLocator.role("heading", { name: expectedHeading }))
              .toExist();
            yield* appPlay
              .expect(
                HtmlLocator.role("navigation", { name: "Settings sections" }),
              )
              .toHaveCount(1);
            expect(
              Locator.attr("aria-label", "Settings sections").all(
                appPlay.root.container,
              ),
            ).toHaveLength(1);
          }).pipe(settingsEnv.provide);
        }

        const env2 = makeWebTestEnv({ url: "/settings/api-keys" });
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(SettingsApiKeysPage, {
            tenantId: "org-1",
            admin: true,
          });

          yield* play.type(HtmlLocator.label("Key name"), "CI Deploy Key");
          yield* play.click(HtmlLocator.role("button", { name: "Create key" }));
          yield* play.expect(Locator.text("CI Deploy Key")).toExist();
          yield* play.expect(Locator.text("tk_live_")).toExist();
          expect(
            env2.state.apiKeys.some((k) => k.name === "CI Deploy Key"),
          ).toBe(true);

          // Revoke via accessible ConfirmAction AlertDialog.
          yield* play.click(
            HtmlLocator.role("button", { name: "Revoke key" }),
          );
          yield* play
            .expect(
              Locator.text(
                "Clients using this key will lose access immediately.",
              ),
            )
            .toExist();
          yield* play.click(
            HtmlLocator.role("button", { name: "Revoke key" }).pipe(
              Locator.inside(Locator.attr("data-slot", "alert-dialog-content")),
            ),
          );
          expect(
            env2.state.apiKeys.some((k) => k.name === "CI Deploy Key"),
          ).toBe(false);
        }).pipe(env2.provide);
      }),
  );

  it.effect(
    "an admin who demotes themselves loses admin controls straight away",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/settings/members",
          api: {
            organizations: [{ id: "org-1", name: "Acme Corp", role: "admin" }],
            permissions: { admin: true, owner: false },
            members: [
              {
                id: "mem-1",
                organizationId: "org-1",
                userId: "user-1",
                role: "admin",
                createdAt: "2026-10-01T10:00:00.000Z",
                name: "Alex Owner",
                email: "owner@example.test",
              },
            ],
          },
          // The server applies the demotion to the caller's own permissions.
          customResponder: (request) => {
            if (
              request.method === "PATCH" &&
              request.pathname === "/api/organizations/org-1/members/mem-1"
            ) {
              env.state.permissions = { admin: false, owner: false };
              env.state.organizations = [
                { id: "org-1", name: "Acme Corp", role: "member" },
              ];
            }
            return new Response(null, { status: 418 });
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const ownRole = HtmlLocator.role("combobox", {
            name: "Role for owner@example.test",
          });
          yield* play.expect(ownRole).toExist();

          yield* play.change(ownRole, "member");
          yield* play.expect(Locator.text("Member role updated.")).toExist();
          expect(env.state.members[0]?.role).toBe("member");

          yield* play.expect(ownRole).toBeAbsent();
          yield* play
            .expect(HtmlLocator.role("button", { name: "Invite member" }))
            .toBeAbsent();
        }).pipe(env.provide);
      }),
  );

  it.effect("copies the command line examples, or says that the browser did not", () => {
    const env = makeWebTestEnv({ url: "/settings/cli" });
    const clipboard = vi.spyOn(navigator, "clipboard", "get");
    const writeText = vi.fn<Clipboard["writeText"]>();
    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      const copy = play.click(HtmlLocator.role("button", { name: "Copy" }));
      const copied = play.expect(Locator.text("Copied to clipboard."));
      const refused = play.expect(Locator.text("Your browser did not copy the text"));

      // A page without https has no clipboard at all.
      clipboard.mockImplementationOnce(() => {
        throw new TypeError("no clipboard");
      });
      yield* copy;
      yield* refused.toExist();
      yield* copied.toBeAbsent();
      expect(String(yield* TestConsole.logLines)).toContain("no clipboard");

      clipboard.mockReturnValue(Object.assign(navigator.clipboard, { writeText }));
      writeText.mockResolvedValue();
      yield* copy;
      yield* copied.toExist();
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining("pnpm cli org list"));
    }).pipe(env.provide);
  });
});
