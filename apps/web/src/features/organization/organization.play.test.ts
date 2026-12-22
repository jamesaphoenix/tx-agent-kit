// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { makeWebTestEnv } from "@/testing";
import { SettingsMembersPage } from "./members-page";
import { SettingsOrganizationPage } from "./organization-page";
import { SettingsWorkspacesPage } from "./workspaces-page";

const members = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `mem-${index}`,
    organizationId: "org-1",
    userId: `user-${index}`,
    role: index === 0 ? "owner" : "member",
    createdAt: "2026-10-01T10:00:00.000Z",
    name: `Person ${index}`,
    email: `person-${index}@example.test`,
  }));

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

  it.effect("SettingsOrganizationPage offers every other member as the new owner", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/organization",
        edge: { members: members(150) },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsOrganizationPage, {
          tenantId: "org-1",
          admin: true,
          owner: true,
        });

        yield* play.expect(HtmlLocator.role("option", { name: "Person 149" })).toExist();
        yield* play.expect(HtmlLocator.role("option", { name: "Person 0" })).toBeAbsent();
        expect(env.listRequests("/members")).toEqual([
          { limit: "100" },
          { limit: "100", cursor: "100" },
        ]);
      }).pipe(env.provide);
    }),
  );

  it.effect("SettingsOrganizationPage loads no members for someone who cannot transfer ownership", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({ url: "/settings/organization" });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsOrganizationPage, {
          tenantId: "org-1",
          admin: true,
          owner: false,
        });

        yield* play.expect(HtmlLocator.label("Organization name")).toExist();
        expect(env.listRequests("/members")).toEqual([]);
      }).pipe(env.provide);
    }),
  );

  it.effect("SettingsMembersPage pages through the members", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/settings/members",
        edge: { members: members(30) },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsMembersPage, {
          tenantId: "org-1",
          currentUserId: "user-0",
          admin: true,
        });

        yield* play.expect(Locator.text("Person 0")).toExist();
        yield* play.expect(Locator.text("Person 29")).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Next" }));
        yield* play.expect(Locator.text("Person 29")).toExist();
        yield* play.expect(Locator.text("Person 0")).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Previous" }));
        yield* play.expect(Locator.text("Person 0")).toExist();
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
