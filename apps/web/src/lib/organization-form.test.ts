import { expect, it } from "vitest";
import { organizationSlug } from "./organization-form";

it("derives a readable URL name from organization names", () => {
  expect(organizationSlug("  Test Team  ")).toBe("test-team");
  expect(organizationSlug("Café & Co.")).toBe("cafe-co");
  expect(organizationSlug("Team___One / Two")).toBe("team-one-two");
  expect(organizationSlug("---")).toBe("");
});
