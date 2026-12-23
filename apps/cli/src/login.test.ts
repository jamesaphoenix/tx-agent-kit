import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock, TestConsole } from "effect/testing";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { loginProfileWithDeviceFlow, loginProfileWithTokenEnv } from "./login";
import { ProfileFolder } from "./profiles";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "cli-login-"));
});
afterEach(() => rmSync(folder, { recursive: true }));
const saved = () => JSON.parse(readFileSync(join(folder, "staging.json"), "utf8"));

const origin = "https://app.example.test";
const outage = () =>
  Response.json(
    { _tag: "ServiceUnavailable", code: "unavailable", message: "The service is unavailable." },
    { status: 503 },
  );
const refused = (error: string, error_description: string) =>
  Response.json({ error, error_description }, { status: 400 });
const deviceCode = () =>
  Response.json({
    device_code: "device-1",
    user_code: "ABCD-EFGH",
    verification_uri: `${origin}/device`,
    verification_uri_complete: `${origin}/device?user_code=ABCD-EFGH`,
    expires_in: 60,
    interval: 5,
  });

/** Runs a login against a server that gives these answers, one after the other. */
const against = <A, E, R>(login: Effect.Effect<A, E, R>, ...answers: Response[]) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error("connect ECONNREFUSED");
    return answer;
  });
  return login.pipe(
    Effect.provideService(ProfileFolder, folder),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
  );
};
const withToken = loginProfileWithTokenEnv("staging", origin, "EXAMPLE_TOKEN");
const withDevice = loginProfileWithDeviceFlow("staging", origin);

layer(Layer.merge(NodeServices.layer, FetchHttpClient.layer))((it) => {
  it.effect("saves a token that the API accepts", () =>
    Effect.gen(function* () {
      vi.stubEnv("EXAMPLE_TOKEN", "example-token");
      yield* against(withToken, Response.json({ userId: "ada" }));
      expect(saved()).toEqual({ url: origin, token: "example-token" });
    }),
  );

  it.effect.each([
    ["refuses it", [Response.json({ code: "unauthorized", message: "Sign in first" }, { status: 401 })], "Sign in first"],
    ["has an outage", [outage()], "The service is unavailable."],
    ["cannot be reached", [], "connect ECONNREFUSED"],
  ] as const)("does not save a token when the API %s, and says why", ([, answers, reason]) =>
    Effect.gen(function* () {
      vi.stubEnv("EXAMPLE_TOKEN", "example-token");
      const error = yield* Effect.flip(against(withToken, ...answers));
      expect(error.message).toContain(reason);
      expect(existsSync(join(folder, "staging.json"))).toBe(false);
    }),
  );

  it.effect("waits until the person has approved the login, and longer when the API asks for it", () =>
    Effect.gen(function* () {
      const login = yield* Effect.forkChild(
        against(
          withDevice,
          deviceCode(),
          refused("authorization_pending", "Authorization pending"),
          refused("slow_down", "Polling too frequently"),
          Response.json({ access_token: "example-token" }),
        ),
      );
      yield* TestClock.adjust("19 seconds");
      expect(yield* TestConsole.errorLines).toEqual([
        `Authorize this CLI at ${origin}/device?user_code=ABCD-EFGH. Code: ABCD-EFGH`,
      ]);
      expect(existsSync(join(folder, "staging.json"))).toBe(false);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(login)).toEqual({ profile: "staging", authenticated: true });
      expect(saved()).toEqual({ url: origin, token: "example-token" });
    }),
  );

  it.effect.each([
    ["cannot start", [outage()], "The service is unavailable."],
    ["is refused", [deviceCode(), refused("access_denied", "Access denied")], "Access denied"],
    ["meets an outage", [deviceCode(), outage()], "The service is unavailable."],
    ["loses the connection", [deviceCode()], "connect ECONNREFUSED"],
    [
      "is not approved in time",
      [deviceCode(), ...Array.from({ length: 20 }, () => refused("authorization_pending", "Authorization pending"))],
      "expired",
    ],
  ] as const)("says why when the login %s", ([, answers, reason]) =>
    Effect.gen(function* () {
      const login = yield* Effect.forkChild(Effect.flip(against(withDevice, ...answers)));
      yield* TestClock.adjust("2 minutes");
      expect((yield* Fiber.join(login)).message).toContain(reason);
    }),
  );
});
