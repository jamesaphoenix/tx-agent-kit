// @vitest-environment happy-dom
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { expect, it, vi } from "vitest";
import { loadWebSettings, webSettings } from "./web-settings";

it("has the settings once the API has answered", async () => {
  const settings = { environment: "staging", spotlight: false };
  const now = () => Promise.race([webSettings, Promise.resolve("waiting")]);

  vi.stubGlobal("fetch", async () => failureResponse("unavailable", "Please try again."));
  await loadWebSettings();
  expect(await now()).toBe("waiting");

  vi.stubGlobal("fetch", async (address: URL) =>
    address.pathname === "/api/web-settings" ? Response.json(settings) : Response.error(),
  );
  await loadWebSettings();
  expect(await now()).toEqual(settings);
});
