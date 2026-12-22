import { Schema } from "effect";
import { expect, it } from "vitest";
import { CreateFeedback } from "./api";

// The table refuses a blank title, and that failure used to look like a database outage.
it("rejects a blank title, but allows spaces around a real one", () => {
  const accepts = Schema.is(CreateFeedback);
  expect(accepts({ title: " Dark mode ", description: "" })).toBe(true);
  expect(accepts({ title: "   ", description: "" })).toBe(false);
  expect(accepts({ title: "", description: "" })).toBe(false);
});
