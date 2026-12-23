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
    const input = { id: "ws", limit: 5, search: undefined, cursor: null };
    expect(urlOf("GET", "/api/:id", input)).toBe("/api/ws?limit=5");
    expect(urlOf("POST", "/api/:id", input)).toBe("/api/ws");
  });

  it("writes list filters the way the API reads them", () => {
    const query = "/api/ws?sortBy=title&filter.status.in=open&filter.status.in=done";
    // The CLI holds a list's input as the operation declares it, an MCP client as the query names it.
    const cli = { id: "ws", sortBy: "title", filters: { status: { in: ["open", "done"] } } };
    const mcp = { id: "ws", sortBy: "title", "filter.status.in": ["open", "done"] };
    expect(urlOf("GET", "/api/:id", cli)).toBe(query);
    expect(urlOf("GET", "/api/:id", mcp)).toBe(query);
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
