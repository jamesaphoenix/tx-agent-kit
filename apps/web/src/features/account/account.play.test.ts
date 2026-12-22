// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { defaultTestSession, makeWebTestEnv } from "@/testing";
import { SettingsProfilePage } from "./profile-page";
import { SettingsSecurityPage } from "./security-page";

describe("Account settings", () => {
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
});
