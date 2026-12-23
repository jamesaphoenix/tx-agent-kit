import { expect, it } from "vitest";
import { observedCallback } from "./telemetry-boundary";

const call = <A>(callback: () => Promise<A>) => observedCallback("vendor", {}, undefined, callback);

it("gives its caller exactly what the callback returns or throws", async () => {
  const cancelled = new TypeError("Cancelled");
  await expect(call(() => Promise.reject(cancelled))).rejects.toBe(cancelled);
  expect(await call(() => Promise.resolve("done"))).toBe("done");
});
