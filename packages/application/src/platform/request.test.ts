import { Result } from "effect";
import { describe, expect, it } from "vitest";
import { requestTarget } from "./request";

const origin = "https://app.example.test";
const urlOf = (method: string, path: string, input: Parameters<typeof requestTarget>[2]) =>
  Result.match(requestTarget(origin, { method, path }, input), {
    onFailure: (error) => error.message,
    onSuccess: ({ url }) => url.href.slice(origin.length),
  });

describe("requestTarget", () => {
  it("fills contract and OpenAPI path parameters the same way", () => {
    const input = { tenantId: "org one", id: "ws" };
    expect(urlOf("DELETE", "/api/:tenantId/workspaces/:id", input)).toBe(
      "/api/org%20one/workspaces/ws",
    );
    expect(urlOf("DELETE", "/api/{tenantId}/workspaces/{id}", input)).toBe(
      "/api/org%20one/workspaces/ws",
    );
  });

  it("sends the remaining fields as a query for a read only", () => {
    const input = { id: "ws", limit: 5, search: undefined, cursor: null, filters: { a: 1 } };
    expect(urlOf("GET", "/api/:id", input)).toBe("/api/ws?limit=5&filters=%7B%22a%22%3A1%7D");
    expect(urlOf("POST", "/api/:id", input)).toBe("/api/ws");
  });

  it("returns the fields that belong in the body", () => {
    const target = requestTarget(origin, { method: "POST", path: "/api/:id" }, { id: "ws", name: "n" });
    expect(Result.map(target, ({ rest }) => rest)).toEqual(Result.succeed({ name: "n" }));
  });

  it.each(["..", ".", "", "a/b", "a\\b", "a%2fb", "bad\nid", "\ud800", "bad\udfffid"])(
    "rejects the path value %j",
    (id) => {
      expect(urlOf("GET", "/api/:id", { id })).toBe("Invalid path parameter id");
    },
  );

  it("names every missing path parameter", () => {
    expect(urlOf("GET", "/api/:tenantId/:id", {})).toBe(
      "Missing path parameter tenantId, Missing path parameter id",
    );
  });
});
