import { createServer } from "node:http";
import { expect, it } from "vitest";
import { assertLocalEndpoint } from "./local-endpoint";
it("rejects a generic or foreign healthy server before credentials are forwarded", async () => {
  let identity = "foreign",
    redirected = false,
    ready = true;
  const server = createServer((_request, response) => {
    if (redirected) {
      response.writeHead(302, { location: "/other" });
      response.end();
      return;
    }
    if (!ready) {
      response.writeHead(503);
      response.end();
      return;
    }
    response.setHeader("x-tx-worktree", identity);
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing test endpoint");
  const endpoint = `http://127.0.0.1:${address.port}`;
  try {
    await expect(assertLocalEndpoint(endpoint, "owned")).rejects.toThrow(
      "another worktree",
    );
    identity = "owned";
    await assertLocalEndpoint(endpoint, "owned");
    ready = false;
    await expect(assertLocalEndpoint(endpoint, "owned")).rejects.toThrow("HTTP 503");
    redirected = true;
    await expect(assertLocalEndpoint(endpoint, "owned")).rejects.toThrow();
    await expect(
      assertLocalEndpoint("https://example.com", "owned"),
    ).rejects.toThrow("local");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
