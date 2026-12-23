// @vitest-environment happy-dom
import { unavailableResponse } from "@tx-agent-kit/runtime/errors";
import { expect, it, vi } from "vitest";
import { loadWebSettings, webSettings } from "./web-settings";

it("has the settings once the API has answered", async () => {
  const settings = { environment: "staging", spotlight: false };
  const now = () => Promise.race([webSettings, Promise.resolve("waiting")]);

  const log = vi.spyOn(console, "log").mockReturnValue();
  vi.stubGlobal("fetch", async () => unavailableResponse());
  await loadWebSettings();
  expect(await now()).toBe("waiting");
  expect(String(log.mock.calls)).toContain("PostHog and Sentry get nothing");
  expect(String(log.mock.calls)).toContain("The service is temporarily unavailable");

  vi.stubGlobal("fetch", async (address: URL) =>
    address.pathname === "/api/web-settings" ? Response.json(settings) : Response.error(),
  );
  await loadWebSettings();
  expect(await now()).toEqual(settings);
});
