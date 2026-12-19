import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  AppApi,
  EdgeApi,
  deriveMcpTools,
  makeAppClient,
  makeEdgeClient,
  operationCatalog,
} from "./api";
import { evaluateOperationAccess } from "./authorization";
import { operations } from "./operations";

describe("@tx-agent-kit/application/api", () => {
  it("keeps operationCatalog aligned with the server operation registry", () => {
    const serverById = new Map(operations.map((item) => [item.id, item]));
    const catalogById = new Map(
      operationCatalog.map((item) => [item.id, item]),
    );

    expect(catalogById.size).toBe(serverById.size);

    for (const [id, op] of serverById) {
      const entry = catalogById.get(id);
      expect(entry, `Missing catalog entry for ${id}`).toBeDefined();
      expect(entry!.group).toBe(op.group);
      expect(entry!.method).toBe(op.method);
      expect(entry!.path).toBe(op.path);
      expect(entry!.access).toBe(op.access);
      expect(entry!.effects).toEqual(op.effects);
      expect(entry!.module).toBe(op.module);
      expect(entry!.protocol).toBe(op.protocol);
    }
  });

  it("derives MCP tools dynamically from EdgeApi without generated JSON", () => {
    const tools = deriveMcpTools();
    expect(tools.length).toBeGreaterThan(50);

    const creditBalance = tools.find(
      (tool) => tool.name === "credits_getCreditAccount",
    );
    expect(creditBalance).toBeDefined();
    expect(creditBalance).toMatchObject({
      operation: "getCreditAccount",
      method: "GET",
      path: "/api/organizations/{tenantId}/credits",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    });
    expect(creditBalance!.inputSchema.required).toContain("tenantId");

    // Protocol endpoints are excluded from MCP tools.
    expect(tools.some((tool) => tool.operation === "health")).toBe(false);
    expect(tools.some((tool) => tool.operation === "identity")).toBe(false);
    expect(tools.some((tool) => tool.operation === "getCapabilities")).toBe(
      false,
    );
    expect(tools.some((tool) => tool.operation === "unsubscribe")).toBe(false);

    // feedbackStatus requires systemAdmin access.
    expect(
      operationCatalog.find((entry) => entry.id === "feedbackStatus")?.access,
    ).toBe("systemAdmin");
  });

  it("builds a typed EdgeClient with custom headers and fetch transport", async () => {
    expect(AppApi).toBe(EdgeApi);
    expect(makeAppClient).toBe(makeEdgeClient);
    expect(EdgeApi.identifier).toBe("edge-api");
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer test-token");
      return Response.json({ ok: true });
    });

    const client = await Effect.runPromise(
      makeEdgeClient("https://api.example.test", {
        headers: { authorization: "Bearer test-token" },
        fetch: mockFetch as typeof globalThis.fetch,
      }),
    );

    const result = await Effect.runPromise(client.health.health());
    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("evaluates operation access synchronously in memory from a single snapshot", () => {
    const getCreditAccount = operations.find(
      (item) => item.id === "getCreditAccount",
    )!;
    const deleteOrg = operations.find(
      (item) => item.id === "deleteOrganization",
    )!;
    const feedbackStatus = operations.find(
      (item) => item.id === "feedbackStatus",
    )!;

    // Member without selected org gets requires_context for tenant-scoped ops.
    expect(
      evaluateOperationAccess(
        {
          enabledModules: new Set(),
          actor: { userId: "u1", headers: new Headers() },
          isSystemAdmin: false,
          tenantId: undefined,
          workspaceId: undefined,
          membershipRoles: undefined,
          workspaceAuthorized: false,
        },
        getCreditAccount,
      ),
    ).toEqual({ allowed: true, status: "requires_context" });

    // Regular member is allowed read ops, denied owner ops, denied systemAdmin ops.
    const memberSnapshot = {
      enabledModules: new Set<string>(),
      actor: { userId: "u1", headers: new Headers() },
      isSystemAdmin: false,
      tenantId: "org-1",
      workspaceId: undefined,
      membershipRoles: new Set(["member"]),
      workspaceAuthorized: false,
    };
    expect(
      evaluateOperationAccess(memberSnapshot, getCreditAccount),
    ).toEqual({ allowed: true, status: "allowed" });
    expect(evaluateOperationAccess(memberSnapshot, deleteOrg).allowed).toBe(
      false,
    );
    expect(
      evaluateOperationAccess(memberSnapshot, feedbackStatus).allowed,
    ).toBe(false);

    // System admin is allowed feedbackStatus.
    expect(
      evaluateOperationAccess(
        { ...memberSnapshot, isSystemAdmin: true },
        feedbackStatus,
      ),
    ).toEqual({ allowed: true, status: "allowed" });
  });
});
