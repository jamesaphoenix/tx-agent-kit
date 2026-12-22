import { pageKind } from "@tx-agent-kit/config";
import { describe, expect, it } from "vitest";
import source from "./routes.ts?raw";

const served = [...source.matchAll(/Route\.make\(\s*"([^"]+)"/g)]
  .flatMap((match) => match[1] ?? [])
  .filter((path) => path !== "/*");

describe("web routes", () => {
  it("finds the routes to check", () => {
    expect(served.length).toBeGreaterThan(30);
  });

  it.each(served)("the API serves %s instead of a 404", (path) => {
    expect(pageKind(path)).toBeDefined();
  });
});
