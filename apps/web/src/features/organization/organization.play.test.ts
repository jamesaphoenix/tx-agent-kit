// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { SettingsMembersPage } from "./members-page";
import { SettingsOrganizationPage } from "./organization-page";
import { SettingsWorkspacesPage } from "./workspaces-page";

describe("Organization settings", () => {
  it.effect("SettingsOrganizationPage renames the organization", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/organization",
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsOrganizationPage, {
          tenantId: "org-1",
          admin: true,
          owner: true,
        });

        yield* play.type(HtmlLocator.label("Organization name"), "Acme Edge");
        yield* play.click(HtmlLocator.role("button", { name: "Save name" }));
        expect(env.state.organizations[0]?.name).toBe("Acme Edge");
      }).pipe(env.provide);
    }),
  );

  it.effect("SettingsMembersPage lists members and invites a new teammate", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/members",
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsMembersPage, {
          tenantId: "org-1",
          currentUserId: "user-1",
          admin: true,
        });

        yield* play.expect(Locator.text("owner@example.test")).toExist();
        yield* play.type(
          HtmlLocator.label("Email address"),
          "new-member@example.test",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Invite member" }));
        yield* play.expect(Locator.text("new-member@example.test")).toExist();
        expect(
          env.state.invitations.some(
            (inv) => inv.email === "new-member@example.test",
          ),
        ).toBe(true);
      }).pipe(env.provide);
    }),
  );

  it.effect("SettingsWorkspacesPage creates and renames a workspace", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/workspaces",
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsWorkspacesPage, {
          tenantId: "org-1",
          admin: true,
        });

        yield* play.expect(Locator.text("Core Product")).toExist();
        yield* play.type(HtmlLocator.label("New workspace name"), "Platform");
        yield* play.click(
          HtmlLocator.role("button", { name: "Create workspace" }),
        );
        yield* play.expect(Locator.text("Platform")).toExist();
        expect(env.state.workspaces.some((w) => w.name === "Platform")).toBe(
          true,
        );

        // Rename the first workspace.
        const renameButtons = HtmlLocator.role("button", { name: "Rename" }).all(
          play.root.container,
        );
        expect(renameButtons.length).toBeGreaterThanOrEqual(1);
        yield* play.click(
          Locator.make("first Rename button", (root) =>
            HtmlLocator.role("button", { name: "Rename" }).all(root).slice(0, 1),
          ),
        );
        yield* play.type(
          HtmlLocator.role("textbox", { name: "Rename workspace" }),
          "Core Workspace",
        );
        yield* play.click(HtmlLocator.role("button", { name: "Save" }));
        yield* play.expect(Locator.text("Core Workspace")).toExist();
      }).pipe(env.provide);
    }),
  );
});
