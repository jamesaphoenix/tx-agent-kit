import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEVTOOLS_SERVER_URL,
  resolveDevToolsServerUrl,
  terminalDevToolsLayer,
} from "./devtools.ts";

describe("Effect UI DevTools headless helper", () => {
  it("normalizes /mcp suffixes and defaults to localhost:4774", () => {
    expect(resolveDevToolsServerUrl("http://127.0.0.1:4888/mcp")).toBe(
      "http://127.0.0.1:4888",
    );
    expect(resolveDevToolsServerUrl("http://127.0.0.1:4888/mcp/")).toBe(
      "http://127.0.0.1:4888",
    );
    expect(resolveDevToolsServerUrl("http://127.0.0.1:4999/")).toBe(
      "http://127.0.0.1:4999",
    );
    expect(DEFAULT_DEVTOOLS_SERVER_URL).toBe("http://127.0.0.1:4774");
  });

  it("constructs a DevToolsHeadless Layer for OpenTUI terminal apps", () => {
    const layer = terminalDevToolsLayer({
      server: "http://127.0.0.1:4774/mcp",
      host: "terminal",
      size: 250,
    });
    expect(layer).toBeDefined();
  });
});
