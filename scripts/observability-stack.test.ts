import { describe, expect, it, vi } from "vitest";
import { parseComposePortUrl, untilReady } from "./observability-stack";

describe("parseComposePortUrl", () => {
  it("normalizes 0.0.0.0 and IPv6 [::] wildcard bindings to 127.0.0.1", () => {
    expect(parseComposePortUrl("0.0.0.0:43180\n", "otel-collector", 4318)).toBe(
      "http://127.0.0.1:43180",
    );
    expect(parseComposePortUrl("[::]:43180\n", "otel-collector", 4318)).toBe(
      "http://127.0.0.1:43180",
    );
    expect(
      parseComposePortUrl("127.0.0.1:43181\n", "otel-collector", 4318),
    ).toBe("http://127.0.0.1:43181");
  });

  it("prefers the IPv4 mapping when docker compose port returns multi-line IPv6 + IPv4 output", () => {
    expect(
      parseComposePortUrl(
        "[::]:55111\n0.0.0.0:55222\n",
        "prometheus",
        9090,
      ),
    ).toBe("http://127.0.0.1:55222");
  });

  it("fails fast on empty or malformed port output", () => {
    expect(() => parseComposePortUrl("", "loki", 3100)).toThrow(
      /Unable to resolve published host port for loki:3100/,
    );
    expect(() => parseComposePortUrl("0.0.0.0:\n", "loki", 3100)).toThrow(
      /Unable to resolve published host port for loki:3100/,
    );
    expect(() => parseComposePortUrl("0.0.0.0:99999\n", "loki", 3100)).toThrow(
      /Unable to resolve published host port for loki:3100/,
    );
  });
});

it("waits for a service, and says why when it never becomes ready", async () => {
  const answers = [503, 200, 503];
  vi.stubGlobal("fetch", async () => new Response(null, { status: answers.shift() ?? 500 }));
  await untilReady("http://127.0.0.1:3100/ready", Date.now() + 60_000);
  await expect(untilReady("http://127.0.0.1:3100/ready", 0)).rejects.toMatchObject({
    message: "http://127.0.0.1:3100/ready is not ready",
    cause: { message: "HTTP 503" },
  });
});
