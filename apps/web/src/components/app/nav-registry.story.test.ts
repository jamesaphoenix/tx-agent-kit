// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story, type TestHost } from "effect/ui/testing";
import { PageShell, PageShellMessage } from "@/components/app/page-shell";
import {
  filterNavItems,
  getNavItems,
  isNavItemActive,
  NAV_ITEMS,
  navItemToRoute,
} from "@/lib/nav-registry";
import { SettingsLayout } from "@/pages/settings/layout";
import { AppRoute } from "@/routes";
import { makeWebTestEnv } from "@/testing";

function hasNestedNav(
  node: TestHost.TestNode,
  insideNav = false,
): boolean {
  if (node._tag !== "Element") return false;
  const isNav = node.tag.toLowerCase() === "nav";
  if (isNav && insideNav) return true;
  const nextInside = insideNav || isNav;
  return node.children.some((child) => hasNestedNav(child, nextInside));
}

const baseShellProps = {
  route: AppRoute.Dashboard(),
  orgId: "org-1",
  orgName: "Acme Corp",
  workspaceId: "ws-1",
  userName: "Alex Owner",
  userEmail: "owner@example.test",
  admin: true,
  organizations: [{ id: "org-1", name: "Acme Corp", role: "owner" }],
  workspaces: [
    { id: "ws-1", name: "Default" },
    { id: "ws-2", name: "Growth" },
  ],
  modules: [
    "features",
    "feedback",
    "credits",
    "billing",
    "notifications",
    "email",
    "campaigns",
    "automations",
    "native-jobs",
    "audit",
    "data",
  ],
  theme: "light" as const,
};

describe("nav-registry and PageShell navigation", () => {
  it("registers Native jobs, Data, canonical /settings/api-keys, /settings/mcp, and gates Product admin on systemAdmin", () => {
    const ids = NAV_ITEMS.map((item) => item.id);
    expect(ids).toContain("native-jobs");
    expect(ids).toContain("data");
    expect(ids).toContain("settings-api-keys");
    expect(ids).toContain("settings-mcp");

    const apiKeys = NAV_ITEMS.find((item) => item.id === "settings-api-keys");
    expect(apiKeys?.path).toBe("/settings/api-keys");
    expect(apiKeys ? navItemToRoute(apiKeys)._tag : undefined).toBe(
      "SettingsApiKeys",
    );

    const mcp = NAV_ITEMS.find((item) => item.id === "settings-mcp");
    expect(mcp?.path).toBe("/settings/mcp");
    expect(mcp ? navItemToRoute(mcp)._tag : undefined).toBe("SettingsMcp");

    // Org admin (isAdmin: true, isSystemAdmin: false) must NOT see Product admin.
    const orgAdminItems = getNavItems({
      modules: [...baseShellProps.modules, "admin"],
      isAdmin: true,
      isSystemAdmin: false,
    });
    expect(orgAdminItems.map((i) => i.id)).not.toContain("admin");

    // System admin (isSystemAdmin: true) sees Product admin.
    const sysAdminItems = getNavItems({
      modules: [...baseShellProps.modules, "admin"],
      isAdmin: false,
      isSystemAdmin: true,
    });
    expect(sysAdminItems.map((i) => i.id)).toContain("admin");

    const allEnabled = getNavItems({
      modules: baseShellProps.modules,
      isAdmin: true,
    });
    expect(filterNavItems(allEnabled, "native").map((i) => i.id)).toContain(
      "native-jobs",
    );
    expect(filterNavItems(allEnabled, "data").map((i) => i.id)).toContain(
      "data",
    );
    expect(filterNavItems(allEnabled, "api key").map((i) => i.id)).toContain(
      "settings-api-keys",
    );
    expect(filterNavItems(allEnabled, "mcp").map((i) => i.id)).toContain(
      "settings-mcp",
    );
  });

  it("maps Settings?tab=... to the matching settings nav item instead of always highlighting profile", () => {
    const settingsItems = getNavItems({ group: "settings" });
    const activeIds = (route: typeof AppRoute.Type) =>
      settingsItems
        .filter((item) => isNavItemActive(route, item))
        .map((item) => item.id);

    expect(activeIds(AppRoute.Settings())).toEqual(["settings-profile"]);
    expect(activeIds(AppRoute.Settings({ search: { tab: "billing" } }))).toEqual([
      "settings-billing",
    ]);
    expect(
      activeIds(AppRoute.Settings({ search: { tab: "api-keys" } })),
    ).toEqual(["settings-api-keys"]);
    expect(activeIds(AppRoute.Settings({ search: { tab: "mcp" } }))).toEqual([
      "settings-mcp",
    ]);
    expect(activeIds(AppRoute.Settings({ search: { tab: "unknown" } }))).toEqual(
      ["settings-profile"],
    );
  });

  it.effect("Story: mobile drawer auto-closes and pushes canonical routes on selection", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(PageShell, baseShellProps);

      story.send(PageShellMessage.OpenedMobileDrawer());
      expect(story.model.mobileDrawerOpen).toBe(true);

      story
        .send(PageShellMessage.SelectedNavItem({ itemId: "native-jobs" }))
        .expectExact(Router.push(AppRoute, AppRoute.NativeJobs()))
        .resolve(Router.Push, "navigated");
      expect(story.model.mobileDrawerOpen).toBe(false);

      story.send(PageShellMessage.OpenedMobileDrawer());
      expect(story.model.mobileDrawerOpen).toBe(true);

      story
        .send(PageShellMessage.SelectedNavItem({ itemId: "data" }))
        .expectExact(Router.push(AppRoute, AppRoute.Data()))
        .resolve(Router.Push, "navigated");
      expect(story.model.mobileDrawerOpen).toBe(false);

      story.send(PageShellMessage.ToggledPalette());
      expect(story.model.paletteOpen).toBe(true);
      story.send(PageShellMessage.UpdatedPaletteQuery({ value: "API keys" }));
      expect(story.model.paletteQuery).toBe("API keys");

      story
        .send(PageShellMessage.SelectedPaletteValue({ value: "page:settings-api-keys" }))
        .expectExact(Router.push(AppRoute, AppRoute.SettingsApiKeys()))
        .resolve(Router.Push, "navigated");
      expect(story.model.paletteOpen).toBe(false);
    }),
  );

  it.effect(
    "HtmlPlay: Cmd+K search finds Native jobs & Data, mobile drawer auto-closes, and zero nested <nav>",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({ url: "/dashboard" });

        const SettingsSlot = Html.component({
          name: "SettingsSlot",
          model: Schema.Struct({}),
          message: Schema.Never,
        }).make({
          init: () => ({}),
          update: ($) => $.model,
          view: (h) =>
            SettingsLayout(
              h,
              { route: AppRoute.SettingsApiKeys() },
              h.div.children("Settings body"),
            ),
        });

        const ShellHarness = Html.component({
          name: "ShellHarness",
          model: Schema.Struct({}),
          message: Schema.Never,
        }).make({
          init: () => ({}),
          update: ($) => $.model,
          view: (h) =>
            PageShell(h, {
              props: baseShellProps,
              slots: {
                content: SettingsSlot(h, {}),
              },
            }),
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ShellHarness, {});

          // Verify zero nested <nav> elements anywhere in PageShell + SettingsLayout.
          expect(hasNestedNav(play.root.container)).toBe(false);

          // Open mobile drawer via menu button and select Native jobs.
          yield* play.click(
            HtmlLocator.role("button", { name: "Open navigation menu" }),
          );
          yield* play.expect(Locator.text("Navigation")).toExist();

          // Click the Native jobs nav item inside the sidebar/drawer.
          const nativeLinks = Locator.attr("data-nav-item", "native-jobs").all(
            play.root.container,
          );
          expect(nativeLinks.length).toBeGreaterThanOrEqual(1);
          // Click the mobile drawer copy (last in DOM inside sheet dialog).
          yield* play.click(
            Locator.attr("data-nav-item", "native-jobs").pipe(
              Locator.inside(Locator.attr("data-slot", "sheet-content")),
            ),
          );
          expect(env.history.entries()).toContain("/native-jobs");

          // Open Cmd+K palette with keyboard shortcut and verify Native jobs, Data, and API keys.
          yield* play.press("k", { meta: true });
          const searchInput = HtmlLocator.role("combobox", {
            name: "Search pages and workspaces",
          });
          const paletteList = Locator.attr("data-slot", "command-list");
          yield* play.type(searchInput, "Data");
          yield* play
            .expect(Locator.text("Data").pipe(Locator.inside(paletteList)))
            .toExist();

          yield* play.type(searchInput, "API keys");
          yield* play
            .expect(Locator.text("API keys").pipe(Locator.inside(paletteList)))
            .toExist();

          yield* play.type(searchInput, "MCP");
          yield* play
            .expect(Locator.text("MCP").pipe(Locator.inside(paletteList)))
            .toExist();

          yield* play.type(searchInput, "Native jobs");
          yield* play
            .expect(
              Locator.text("Native jobs").pipe(Locator.inside(paletteList)),
            )
            .toExist();

          // Zero nested <nav> even with overlays rendered.
          expect(hasNestedNav(play.root.container)).toBe(false);

          // Picking a page works even when the query already is its exact name.
          yield* play.type(searchInput, "API keys");
          yield* play.click(Locator.text("API keys").pipe(Locator.inside(paletteList)));
          expect(env.history.entries()).toContain("/settings/api-keys");
        }).pipe(env.provide);
      }),
  );
});
