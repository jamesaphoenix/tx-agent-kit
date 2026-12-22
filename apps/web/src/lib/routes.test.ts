import { pageKind } from "@tx-agent-kit/config";
import { describe, expect, it } from "vitest";
import source from "./routes.ts?raw";

const paths = [
  ...source.matchAll(/Route\.(?:make|redirect)\(\s*"([^"]+)"/g),
].flatMap((match) => match[1] ?? []);

// The API redirects /journal to /blog before it looks at pages.
const served = paths.filter((path) => path !== "/*" && !path.startsWith("/journal"));

describe("web routes", () => {
  it("finds the routes to check", () => {
    expect(served.length).toBeGreaterThan(30);
  });

  it.each(served)("the API serves %s instead of a 404", (path) => {
    expect(pageKind(path)).toBeDefined();
  });
});
