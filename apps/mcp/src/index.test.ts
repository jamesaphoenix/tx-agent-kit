import { createConnection } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createMcpFetchHandler,
  startMcpHttpServer,
  startMcpStdioServer,
  type McpEnv,
} from "./index";

describe("Node MCP server", () => {
  it("skips redundant /api/identity pre-flight and propagates W3C trace headers", async () => {
    const calls: { url: string; headers: Headers }[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      calls.push({ url: req.url, headers: new Headers(req.headers) });
      if (req.url.includes("/api/capabilities")) {
        return Response.json([
          {
            id: "getCreditAccount",
            command: "credits balance",
            method: "GET",
            path: "/api/organizations/:tenantId/credits",
            access: "member",
            status: "allowed",
            effects: {
              readOnly: true,
              billable: false,
              destructive: false,
              idempotent: true,
            },
            surfaces: ["api", "sdk", "cli", "mcp"],
          },
        ]);
      }
      return Response.json({ tenantId: "org-1", balance: 42 });
    });

    const env: McpEnv = {
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    };
    const handler = createMcpFetchHandler(env);

    const traceparent =
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const tracestate = "vendor=value";

    const response = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer org_test_key",
          traceparent,
          tracestate,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "credits_getCreditAccount",
            arguments: { tenantId: "org-1" },
          },
        }),
      }),
    );

    expect(response.status).toBe(200);
    // Must NEVER call /api/identity; only /api/capabilities + downstream tool endpoint.
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/api/capabilities",
      "/api/organizations/org-1/credits",
    ]);
    for (const call of calls) {
      expect(call.headers.get("traceparent")).toBe(traceparent);
      expect(call.headers.get("tracestate")).toBe(tracestate);
    }
  });

  it("returns 401 with WWW-Authenticate directly when /api/capabilities rejects auth", async () => {
    const fetchMock = vi.fn(
      async () => new Response("Unauthorized", { status: 401 }),
    );
    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });

    const response = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "https://app.example.test/.well-known/oauth-protected-resource/mcp",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects dot-segment, slash, percent, empty, and control-character path parameter injection", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      calls.push(new URL(req.url).pathname);
      if (req.url.includes("/api/capabilities")) {
        return Response.json([
          {
            id: "getWorkspace",
            command: "workspace get",
            method: "GET",
            path: "/api/organizations/:tenantId/workspaces/:id",
            access: "member",
            status: "allowed",
            effects: {
              readOnly: true,
              billable: false,
              destructive: false,
              idempotent: true,
            },
            surfaces: ["api", "sdk", "cli", "mcp"],
          },
        ]);
      }
      return Response.json({ id: "unexpected" });
    });

    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test/",
      fetch: fetchMock,
    });

    for (const badId of [
      "..",
      ".",
      "",
      "a/b",
      "a\\b",
      "a%2fb",
      "bad\nid",
      "\ud800",
      "bad\udfffid",
    ]) {
      calls.length = 0;
      const response = await handler(
        new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            origin: "https://app.example.test",
            authorization: "Bearer org_test_key",
            traceparent: "malformed-traceparent",
            tracestate: "x".repeat(600),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "workspace_getWorkspace",
              arguments: { tenantId: "org-1", id: badId },
            },
          }),
        }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        result?: { isError?: boolean; content?: { text: string }[] };
      };
      expect(body.result?.isError).toBe(true);
      // Only /api/capabilities should be called; the forged path must never hit the API.
      expect(calls).toEqual(["/api/capabilities"]);
    }
  });

  it("validates Origin against normalized APP_URL origin and strips invalid trace headers", async () => {
    const seenHeaders: Headers[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seenHeaders.push(new Headers(req.headers));
      return Response.json([]);
    });
    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test/trailing/",
      fetch: fetchMock,
    });

    const rejected = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example.test",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(rejected.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    const accepted = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          origin: "https://app.example.test",
          traceparent: "not-a-valid-traceparent",
          tracestate: "vendor=1",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(accepted.status).toBe(200);
    expect(seenHeaders[0]?.get("traceparent")).toBeNull();
    expect(seenHeaders[0]?.get("tracestate")).toBeNull();
  });

  it("enforces and auto-fills pinned tenantId and workspaceId inside nested args.body", async () => {
    const forwardedBodies: Array<{ url: string; body: string }> = [];
    const fetchMock = vi.fn(async (req: Request) => {
      if (req.url.includes("/api/capabilities")) {
        return Response.json([
          {
            id: "createInvitation",
            command: "members invite",
            method: "POST",
            path: "/api/organizations/:tenantId/invitations",
            access: "admin",
            status: "allowed",
            effects: {
              readOnly: false,
              billable: false,
              destructive: false,
              idempotent: false,
            },
            surfaces: ["api", "sdk", "cli", "mcp"],
          },
        ]);
      }
      forwardedBodies.push({ url: req.url, body: await req.text() });
      return Response.json({ id: "inv-1" });
    });

    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });

    // 1. Mismatched args.body.workspaceId against pinned ?workspaceId=ws-pinned is rejected with 400.
    const mismatchRes = await handler(
      new Request(
        "https://app.example.test/mcp?tenantId=org-pinned&workspaceId=ws-pinned",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer org_test_key",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "members_createInvitation",
              arguments: {
                body: {
                  email: "user@example.test",
                  workspaceId: "ws-foreign",
                },
              },
            },
          }),
        },
      ),
    );
    expect(mismatchRes.status).toBe(200);
    const mismatchPayload = (await mismatchRes.json()) as {
      result?: { isError?: boolean; content?: { text: string }[] };
    };
    expect(mismatchPayload.result?.isError).toBe(true);
    expect(mismatchPayload.result?.content?.[0]?.text).toContain('"status":400');
    expect(forwardedBodies).toHaveLength(0);

    // 2. Omitted args.body.workspaceId is auto-filled from pinned ?workspaceId=ws-pinned.
    const autoRes = await handler(
      new Request(
        "https://app.example.test/mcp?tenantId=org-pinned&workspaceId=ws-pinned",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer org_test_key",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "members_createInvitation",
              arguments: {
                body: {
                  email: "user@example.test",
                },
              },
            },
          }),
        },
      ),
    );
    expect(autoRes.status).toBe(200);
    expect(forwardedBodies).toHaveLength(1);
    expect(new URL(forwardedBodies[0]!.url).pathname).toBe(
      "/api/organizations/org-pinned/invitations",
    );
    expect(JSON.parse(forwardedBodies[0]!.body)).toEqual({
      email: "user@example.test",
      workspaceId: "ws-pinned",
    });
  });

  it("serves Streamable HTTP over a real Node HTTP server on an ephemeral port", async () => {
    const fetchMock = vi.fn(async (req: Request) => {
      if (req.url.includes("/api/capabilities")) {
        return Response.json([
          {
            id: "getCreditAccount",
            command: "credits balance",
            method: "GET",
            path: "/api/organizations/:tenantId/credits",
            access: "member",
            status: "allowed",
            effects: {
              readOnly: true,
              billable: false,
              destructive: false,
              idempotent: true,
            },
            surfaces: ["api", "sdk", "cli", "mcp"],
          },
        ]);
      }
      return Response.json({ tenantId: "org-1", balance: 99 });
    });

    const server = await startMcpHttpServer(
      { APP_URL: "http://127.0.0.1:4000", fetch: fetchMock },
      { port: 0, host: "127.0.0.1" },
    );
    try {
      const response = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer key",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "credits_getCreditAccount",
            arguments: { tenantId: "org-1" },
          },
        }),
      });
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        result?: { isError?: boolean; content?: { text: string }[] };
      };
      expect(payload.result?.isError).toBe(false);
      expect(JSON.parse(payload.result?.content?.[0]?.text ?? "{}")).toEqual({
        tenantId: "org-1",
        balance: 99,
      });
    } finally {
      await server.close();
    }
  });

  it("runs over StdioServerTransport with dynamic capabilities and pinned context", async () => {
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seenUrls.push(req.url);
      if (req.url.includes("/api/capabilities")) {
        return Response.json([
          {
            id: "getCreditAccount",
            command: "credits balance",
            method: "GET",
            path: "/api/organizations/:tenantId/credits",
            access: "member",
            status: "allowed",
            effects: {
              readOnly: true,
              billable: false,
              destructive: false,
              idempotent: true,
            },
            surfaces: ["api", "sdk", "cli", "mcp"],
          },
        ]);
      }
      return Response.json({ tenantId: "org-stdio", balance: 77 });
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const lines: string[] = [];
    let buffer = "";
    stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        lines.push(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf("\n");
      }
    });

    const handle = await startMcpStdioServer(
      {
        APP_URL: "http://127.0.0.1:4000",
        AUTH_TOKEN: "stdio-token",
        TENANT_ID: "org-stdio",
        fetch: fetchMock,
      },
      { stdin, stdout },
    );

    const waitForLines = async (count: number) => {
      const deadline = Date.now() + 3000;
      while (lines.length < count) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for ${count} stdio responses`);
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 10));
      }
    };

    try {
      stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        })}\n`,
      );
      await waitForLines(1);
      const listed = JSON.parse(lines[0]!) as {
        result: { tools: { name: string }[] };
      };
      expect(listed.result.tools.map((t) => t.name)).toEqual([
        "credits_getCreditAccount",
      ]);

      // Auto-fills pinned TENANT_ID on call.
      stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "credits_getCreditAccount", arguments: {} },
        })}\n`,
      );
      await waitForLines(2);
      const called = JSON.parse(lines[1]!) as {
        result: { isError: boolean; content: { text: string }[] };
      };
      expect(called.result.isError).toBe(false);
      expect(JSON.parse(called.result.content[0]!.text)).toEqual({
        tenantId: "org-stdio",
        balance: 77,
      });

      // Rejects mismatched tenantId against pinned TENANT_ID.
      stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "credits_getCreditAccount",
            arguments: { tenantId: "org-other" },
          },
        })}\n`,
      );
      await waitForLines(3);
      const rejected = JSON.parse(lines[2]!) as {
        result: { isError: boolean };
      };
      expect(rejected.result.isError).toBe(true);
      expect(
        seenUrls.some((url) => url.includes("/api/organizations/org-other")),
      ).toBe(false);
    } finally {
      await handle.close();
      stdin.end();
      stdout.end();
    }
  });

  it("enforces operator-pinned TENANT_ID and WORKSPACE_ID against query override or empty-clear", async () => {
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seenUrls.push(req.url);
      return Response.json([]);
    });

    const pinnedHandler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      TENANT_ID: "org-operator",
      WORKSPACE_ID: "ws-operator",
      fetch: fetchMock,
    });

    for (const query of [
      "?tenantId=org-attacker",
      "?tenantId=",
      "?tenantId=org-operator&tenantId=org-attacker",
      "?workspaceId=ws-attacker",
      "?workspaceId=",
    ]) {
      const response = await pinnedHandler(
        new Request(`https://app.example.test/mcp${query}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );
      expect(response.status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Matching query parameters succeed and preserve pinned context.
    const matching = await pinnedHandler(
      new Request(
        "https://app.example.test/mcp?tenantId=org-operator&workspaceId=ws-operator",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        },
      ),
    );
    expect(matching.status).toBe(200);
    expect(seenUrls[0]).toContain("tenantId=org-operator");
    expect(seenUrls[0]).toContain("workspaceId=ws-operator");

    // Empty query params are treated as absent when operator env is not pinned.
    seenUrls.length = 0;
    const unpinnedHandler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });
    const emptyQueryRes = await unpinnedHandler(
      new Request("https://app.example.test/mcp?tenantId=&workspaceId=", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(emptyQueryRes.status).toBe(200);
    expect(new URL(seenUrls[0]!).searchParams.get("tenantId")).toBeNull();
    expect(new URL(seenUrls[0]!).searchParams.get("workspaceId")).toBeNull();
  });

  it("rejects empty Origin header with 403 and non-/mcp paths with 404", async () => {
    const fetchMock = vi.fn(async () => Response.json([]));
    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });

    const emptyOrigin = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(emptyOrigin.status).toBe(403);

    for (const path of ["/", "/admin", "/mcp/extra"]) {
      const notFound = await handler(
        new Request(`https://app.example.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
      );
      expect(notFound.status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces 256 KiB request body cap (413) and rejects malformed Host or protocol-relative targets (400)", async () => {
    const fetchMock = vi.fn(async () => Response.json([]));
    const server = await startMcpHttpServer(
      { APP_URL: "http://127.0.0.1:4000", fetch: fetchMock },
      { port: 0, host: "127.0.0.1" },
    );

    const rawHttpRequest = (raw: string): Promise<string> =>
      new Promise((resolveRaw, rejectRaw) => {
        const socket = createConnection(
          { host: "127.0.0.1", port: server.port },
          () => {
            socket.write(raw);
          },
        );
        let output = "";
        socket.on("data", (chunk) => {
          output += chunk.toString("utf8");
        });
        socket.on("end", () => resolveRaw(output));
        socket.on("error", rejectRaw);
      });

    try {
      const oversized = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: "x".repeat(256 * 1024 + 64),
      });
      expect(oversized.status).toBe(413);

      const protocolRelative = await rawHttpRequest(
        "POST //evil.example/mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}",
      );
      expect(protocolRelative).toContain("HTTP/1.1 400");

      const malformedHost = await rawHttpRequest(
        "POST /mcp HTTP/1.1\r\nHost: evil.example/path\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}",
      );
      expect(malformedHost).toContain("HTTP/1.1 400");

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("rejects non-plain-object args.body and cancels unread 401 discovery streams", async () => {
    let streamCancelled = false;
    const unauthHandler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              streamCancelled = true;
            },
            start(controller) {
              controller.enqueue(new TextEncoder().encode("unauthorized"));
            },
          }),
          { status: 401 },
        ),
    });
    const unauthRes = await unauthHandler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(streamCancelled).toBe(true);

    const forwarded: string[] = [];
    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: async (req: Request) => {
        if (req.url.includes("/api/capabilities")) {
          return Response.json([
            {
              id: "createInvitation",
              command: "members invite",
              method: "POST",
              path: "/api/organizations/:tenantId/invitations",
              access: "admin",
              status: "allowed",
              effects: {
                readOnly: false,
                billable: false,
                destructive: false,
                idempotent: false,
              },
              surfaces: ["api", "sdk", "cli", "mcp"],
            },
          ]);
        }
        forwarded.push(req.url);
        return Response.json({ id: "inv-1" });
      },
    });

    for (const badBody of ["not-an-object", [1, 2], null, 42]) {
      const response = await handler(
        new Request("https://app.example.test/mcp?tenantId=org-1", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer org_test_key",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "members_createInvitation",
              arguments: { body: badBody },
            },
          }),
        }),
      );
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        result?: { isError?: boolean; content?: { text: string }[] };
      };
      expect(payload.result?.isError).toBe(true);
      expect(payload.result?.content?.[0]?.text).toContain("plain JSON object");
    }
    expect(forwarded).toHaveLength(0);
  });

  it("enforces pinned WORKSPACE_ID on workspace-by-id {id} paths, auto-fills omitted id, and blocks workspace_createWorkspace", async () => {
    const forwarded: Array<{ method: string; pathname: string }> = [];
    const workspaceCaps = [
      {
        id: "getWorkspace",
        command: "workspace get",
        method: "GET",
        path: "/api/organizations/:tenantId/workspaces/:id",
        access: "member",
        status: "allowed",
        effects: {
          readOnly: true,
          billable: false,
          destructive: false,
          idempotent: true,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "deleteWorkspace",
        command: "workspace delete",
        method: "DELETE",
        path: "/api/organizations/:tenantId/workspaces/:id",
        access: "admin",
        status: "allowed",
        effects: {
          readOnly: false,
          billable: false,
          destructive: true,
          idempotent: false,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "createWorkspace",
        command: "workspace create",
        method: "POST",
        path: "/api/organizations/:tenantId/workspaces",
        access: "admin",
        status: "allowed",
        effects: {
          readOnly: false,
          billable: false,
          destructive: false,
          idempotent: false,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "assignWorkspaceMember",
        command: "workspace assign",
        method: "POST",
        path: "/api/organizations/:tenantId/workspaces/:id/members",
        access: "admin",
        status: "allowed",
        effects: {
          readOnly: false,
          billable: false,
          destructive: false,
          idempotent: false,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
    ];

    const fetchMock = vi.fn(async (req: Request) => {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/api/capabilities") {
        return Response.json(workspaceCaps);
      }
      forwarded.push({ method: req.method, pathname });
      return Response.json({ id: "ws-1" });
    });

    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      TENANT_ID: "org-1",
      WORKSPACE_ID: "ws-1",
      fetch: fetchMock,
    });

    const postMcp = (payload: object) =>
      handler(
        new Request("https://app.example.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer org_test_key",
          },
          body: JSON.stringify(payload),
        }),
      );

    // 1. workspace_createWorkspace is excluded from tools/list when WORKSPACE_ID is pinned.
    const listRes = await postMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      result: { tools: { name: string }[] };
    };
    const listedNames = listBody.result.tools.map((t) => t.name);
    expect(listedNames).not.toContain("workspace_createWorkspace");
    expect(listedNames).toContain("workspace_getWorkspace");
    expect(listedNames).toContain("workspace_deleteWorkspace");

    // 2. Direct call to workspace_createWorkspace is blocked when WORKSPACE_ID is pinned.
    const createRes = await postMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "workspace_createWorkspace",
        arguments: { body: { name: "Rogue WS", slug: "rogue" } },
      },
    });
    expect(createRes.status).toBe(200);
    const createBody = (await createRes.json()) as {
      error?: { message: string };
      result?: { isError?: boolean };
    };
    expect(createBody.error ?? createBody.result?.isError).toBeTruthy();

    // 3. workspace_deleteWorkspace({ id: "ws-2" }) is rejected against pinned ws-1.
    const deleteRes = await postMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "workspace_deleteWorkspace",
        arguments: { id: "ws-2" },
      },
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as {
      result?: { isError?: boolean; content?: { text: string }[] };
    };
    expect(deleteBody.result?.isError).toBe(true);
    expect(deleteBody.result?.content?.[0]?.text).toContain("selected MCP context");

    // 4. workspace_assignWorkspaceMember({ id: "ws-2", ... }) is rejected against pinned ws-1.
    const assignRes = await postMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "workspace_assignWorkspaceMember",
        arguments: { id: "ws-2", body: { userId: "u-1" } },
      },
    });
    expect(assignRes.status).toBe(200);
    const assignBody = (await assignRes.json()) as {
      result?: { isError?: boolean };
    };
    expect(assignBody.result?.isError).toBe(true);
    expect(forwarded).toHaveLength(0);

    // 5. workspace_getWorkspace({}) auto-fills pinned tenantId and workspaceId as {id}.
    const getRes = await postMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "workspace_getWorkspace",
        arguments: {},
      },
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      result?: { isError?: boolean };
    };
    expect(getBody.result?.isError).toBe(false);
    expect(forwarded).toEqual([
      { method: "GET", pathname: "/api/organizations/org-1/workspaces/ws-1" },
    ]);
  });

  it("blocks non-tenant-scoped tools when operator TENANT_ID is pinned", async () => {
    const forwarded: string[] = [];
    const mixedCaps = [
      {
        id: "createOrganization",
        command: "org create",
        method: "POST",
        path: "/api/organizations",
        access: "authenticated",
        status: "allowed",
        effects: {
          readOnly: false,
          billable: false,
          destructive: false,
          idempotent: false,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "listOrganizations",
        command: "org list",
        method: "GET",
        path: "/api/organizations",
        access: "authenticated",
        status: "allowed",
        effects: {
          readOnly: true,
          billable: false,
          destructive: false,
          idempotent: true,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "acceptInvitation",
        command: "invites accept",
        method: "POST",
        path: "/api/invitations/:id/accept",
        access: "authenticated",
        status: "allowed",
        effects: {
          readOnly: false,
          billable: false,
          destructive: false,
          idempotent: false,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
      {
        id: "getCreditAccount",
        command: "credits balance",
        method: "GET",
        path: "/api/organizations/:tenantId/credits",
        access: "member",
        status: "allowed",
        effects: {
          readOnly: true,
          billable: false,
          destructive: false,
          idempotent: true,
        },
        surfaces: ["api", "sdk", "cli", "mcp"],
      },
    ];

    const fetchMock = vi.fn(async (req: Request) => {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/api/capabilities") {
        return Response.json(mixedCaps);
      }
      forwarded.push(pathname);
      return Response.json({ ok: true });
    });

    const operatorPinned = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      TENANT_ID: "org-operator",
      fetch: fetchMock,
    });

    const listRes = await operatorPinned(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      result: { tools: { name: string }[] };
    };
    expect(listed.result.tools.map((t) => t.name)).toEqual([
      "credits_getCreditAccount",
    ]);

    // Direct call to organizations_createOrganization is blocked.
    const createOrgRes = await operatorPinned(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer token",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "organizations_createOrganization",
            arguments: { body: { name: "Evil", slug: "evil" } },
          },
        }),
      }),
    );
    expect(createOrgRes.status).toBe(200);
    const createOrgBody = (await createOrgRes.json()) as {
      error?: { message: string };
      result?: { isError?: boolean };
    };
    expect(createOrgBody.error ?? createOrgBody.result?.isError).toBeTruthy();
    expect(forwarded).toHaveLength(0);

    // Query-only ?tenantId without operator TENANT_ID still exposes non-tenant tools.
    const queryOnly = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });
    const queryListRes = await queryOnly(
      new Request("https://app.example.test/mcp?tenantId=org-1", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      }),
    );
    expect(queryListRes.status).toBe(200);
    const queryListed = (await queryListRes.json()) as {
      result: { tools: { name: string }[] };
    };
    expect(queryListed.result.tools.map((t) => t.name)).toContain(
      "organizations_createOrganization",
    );
  });

  it("rejects JSON-RPC array batches on POST /mcp with 400 before discovery or dispatch", async () => {
    const fetchMock = vi.fn(async () => Response.json([]));
    const handler = createMcpFetchHandler({
      APP_URL: "https://app.example.test",
      fetch: fetchMock,
    });

    const batchRes = await handler(
      new Request("https://app.example.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer token",
        },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          { jsonrpc: "2.0", id: 2, method: "tools/list" },
        ]),
      }),
    );
    expect(batchRes.status).toBe(400);
    expect(await batchRes.json()).toEqual({
      error: "JSON-RPC batch requests are not supported.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
