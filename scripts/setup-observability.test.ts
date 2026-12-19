import { expect, it } from "vitest";
import { validateObservability } from "./setup-observability";
it("requires an explicit deployed choice and an authenticated HTTPS origin", () => {
  expect(validateObservability("", "prod")).not.toEqual([]);
  expect(validateObservability("console", "staging")).not.toEqual([]);
  expect(
    validateObservability("gcp", "prod", "http://collector.example.test"),
  ).not.toEqual([]);
  expect(
    validateObservability(
      "gcp",
      "prod",
      "https://user:password@collector.example.test",
    ),
  ).not.toEqual([]);
  expect(
    validateObservability("gcp", "prod", "https://collector.example.test"),
  ).toEqual([]);
  expect(validateObservability("off", "prod")).toEqual([]);
  expect(validateObservability("local", "local")).toEqual([]);
});
