// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { App } from "@/app";
import { SettingsApiKeysPage } from "@/pages/settings/api-keys";
import { SettingsMembersPage } from "@/pages/settings/members";
import { SettingsOrganizationPage } from "@/pages/settings/organization";
import { SettingsProfilePage } from "@/pages/settings/profile";
import { SettingsSecurityPage } from "@/pages/settings/security";
import { SettingsWorkspacesPage } from "@/pages/settings/workspaces";
import { AppRoute } from "@/routes";
import { defaultTestSession, makeWebTestEnv } from "@/testing";

describe("Settings routes and mutations", () => {
  it.effect("SettingsProfilePage updates the user display name", () =>
    Effect.gen(function* () {
      const updatedNames: string[] = [];
      const env = makeWebTestEnv({
        url: "/settings/profile",
        auth: {
          updateUser: ({ name }) => {
            updatedNames.push(name);
            return Effect.void;
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsProfilePage, {
          userName: "Alex Owner",
          userEmail: "owner@example.test",
        });

        yield* play.type(HtmlLocator.label("Full name"), "Jordan Updated");
        yield* play.submit(Locator.tag("form"));
        yield* play.expect(Locator.text("Profile updated.")).toExist();
        expect(updatedNames).toEqual(["Jordan Updated"]);
      }).pipe(env.provide);
    }),
  );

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

  it.effect("SettingsSecurityPage changes password and revokes another session", () =>
    Effect.gen(function* () {
      const revokedTokens: string[] = [];
      let passwordChanged = false;
      const env = makeWebTestEnv({
        url: "/settings/security",
        auth: {
          changePassword: () => {
            passwordChanged = true;
            return Effect.void;
          },
          listSessions: () =>
            Effect.succeed([
              defaultTestSession.session,
              {
                id: "sess-2",
                token: "tok-other-device",
                updatedAt: "2026-10-01T12:00:00.000Z",
                activeOrganizationId: "org-1",
              },
            ]),
          revokeSession: (token) => {
            revokedTokens.push(token);
            return Effect.void;
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SettingsSecurityPage, {
          currentSessionId: "sess-1",
        });

        yield* play.type(
          HtmlLocator.label("Current password"),
          "old-password-1234",
        );
        yield* play.type(
          HtmlLocator.label("New password"),
          "brand-new-password-1234",
        );
        yield* play.click(
          HtmlLocator.role("button", { name: "Update password" }),
        );
        expect(passwordChanged).toBe(true);

        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        expect(revokedTokens).toEqual(["tok-other-device"]);
      }).pipe(env.provide);
    }),
  );

  it.effect(
    "an admin who demotes themselves loses admin controls straight away",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/settings/members",
          edge: {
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
});
