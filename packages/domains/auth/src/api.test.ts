import { expect, it } from "vitest";
import { ApiKeyPublicSchema } from "./api";

it("omits an API key's hash and permissions from ApiKeyPublicSchema", () => {
  expect("key" in ApiKeyPublicSchema.fields).toBe(false);
  expect("permissions" in ApiKeyPublicSchema.fields).toBe(false);
});
