import { Effect, Exit, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { describe, expect, it, vi } from "vitest";
import { operations, operationsById } from "@tx-agent-kit/application";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProfileFolder, writeCliProfile } from "./profiles";
import { decodeResult, executeRemoteOperation, fetchRemoteCapabilities } from "./transport";

const createWorkspace = operations.find((op) => op.id === "createWorkspace");
if (!createWorkspace) throw new Error("No createWorkspace operation");
const operation = createWorkspace;

const mockHttpClient = (
  handler: (
    request: {
      readonly url: string;
      readonly method: string;
      readonly headers: Record<string, string>;
      readonly bodyText: string | undefined;
    },
  ) => Response,
) => {
  const spy = vi.fn(handler);
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const headersRecord: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        headersRecord[key.toLowerCase()] = value;
      }
      const bodyText =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : undefined;
      const response = spy({
        url: request.url,
        method: request.method,
        headers: headersRecord,
        bodyText,
      });
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
  return {
    spy,
    layer: Layer.succeed(HttpClient.HttpClient, client),
  };
};

describe("CLI remote Effect HttpClient transport", () => {
  it("sends catalog commands with escaped path params, bearer token, and JSON body", async () => {
    const { spy, layer } = mockHttpClient((request) => {
      expect(request.url).toBe(
        "https://api.example.test/api/organizations/org%20one/workspaces",
      );
      expect(request.method).toBe("POST");
      expect(request.headers.authorization).toBe("Bearer credential");
      expect(JSON.parse(request.bodyText ?? "{}")).toMatchObject({
        name: "Prototype",
      });
      return Response.json({ id: "workspace", name: "Prototype" });
    });

    const result = await Effect.runPromise(
      executeRemoteOperation(
        "https://api.example.test",
        "credential",
        operation,
        { tenantId: "org one", name: "Prototype" },
      ).pipe(Effect.provide(layer)),
    );

    expect(result).toMatchObject({ id: "workspace" });
    expect(spy).toHaveBeenCalledOnce();
  });

  it("reads an API result back into the operation's types, dates included", async () => {
    const workspace = {
      id: "team-1",
      name: "Design",
      memberCount: 1,
      organizationId: "org-1",
      updatedAt: null,
    };
    expect(
      await Effect.runPromise(
        decodeResult(operationsById.getWorkspace.output, {
          ...workspace,
          createdAt: "2026-01-02T03:04:05.000Z",
        }),
      ),
    ).toEqual({ ...workspace, createdAt: new Date("2026-01-02T03:04:05.000Z") });
  });

  it("says what is wrong with an API result that it cannot read back", async () => {
    const error = await Effect.runPromise(
      Effect.flip(decodeResult(operationsById.getWorkspace.output, { id: "team-1" })),
    );
    expect(error.cause).toMatchObject({ message: expect.stringContaining('["name"]') });
  });

  it("shows the status of an answer that is not from the API", async () => {
    const { layer } = mockHttpClient(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    const refusal = await Effect.runPromise(
      executeRemoteOperation("https://api.example.test", "credential", operation, {
        tenantId: "org",
        name: "Prototype",
      }).pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(refusal).toMatchObject({ code: "HTTP_ERROR", message: "Request failed (502)" });
  });

  it("says why the API could not be reached", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: new Error("getaddrinfo ENOTFOUND api.example.test"),
    });
    const failure = await Effect.runPromise(
      executeRemoteOperation("https://api.example.test", "credential", operation, {
        tenantId: "org",
        name: "Prototype",
      }).pipe(
        Effect.flip,
        Effect.provideService(FetchHttpClient.Fetch, () => Promise.reject(refused)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
    expect(failure.message).toBe(
      "Request failed for createWorkspace: Transport error (POST https://api.example.test/api/organizations/org/workspaces): fetch failed: getaddrinfo ENOTFOUND api.example.test",
    );
  });

  it("lists what a remote login may do here, or says in the API's words why it cannot", async () => {
    const capability = (id: string, surfaces: string[]) => ({
      id,
      command: id,
      method: "GET",
      path: "/api/example",
      access: "user",
      status: "allowed",
      effects: { readOnly: true, billable: false, destructive: false, idempotent: true },
      surfaces,
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json([capability("listFeatures", ["cli", "mcp"]), capability("hidden", ["mcp"])]),
      )
      .mockResolvedValueOnce(
        Response.json({ code: "unavailable", message: "Please try again." }, { status: 503 }),
      );
    const list = fetchRemoteCapabilities(
      { url: "https://api.example.test", token: "credential" },
      { tenantId: "org", workspaceId: undefined },
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));

    const listed = await Effect.runPromise(list.pipe(Effect.provide(FetchHttpClient.layer)));
    expect(listed.map(({ id }) => id)).toEqual(["listFeatures"]);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "https://api.example.test/api/capabilities?tenantId=org",
    );
    expect(
      await Effect.runPromise(list.pipe(Effect.flip, Effect.provide(FetchHttpClient.layer))),
    ).toMatchObject({ code: "unavailable", message: "Please try again." });
  });

  // Without this, "remove from workspace .." reached the endpoint that removes a member from the
  // whole organization.
  it.each(["..", ".", "a/b", "a%2Fb", ""])(
    "refuses the path value %j instead of calling a different endpoint",
    async (id) => {
      const { spy, layer } = mockHttpClient(() => Response.json({}));
      const unassign = operations.find((op) => op.id === "unassignWorkspaceMember");
      if (!unassign) throw new Error("No unassignWorkspaceMember operation");
      const exit = await Effect.runPromiseExit(
        executeRemoteOperation("https://api.example.test", "credential", unassign, {
          tenantId: "org",
          id,
          userId: "user",
        }).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it("preserves API error details and validates input before transport", async () => {
    const { spy, layer } = mockHttpClient(() =>
      Response.json(
        { code: "forbidden", message: "Administrator access required" },
        { status: 403 },
      ),
    );

    const apiFailure = await Effect.runPromiseExit(
      executeRemoteOperation(
        "https://api.example.test",
        "credential",
        operation,
        { tenantId: "org", name: "Prototype" },
      ).pipe(Effect.provide(layer)),
    );
    expect(Exit.isFailure(apiFailure)).toBe(true);
    if (Exit.isFailure(apiFailure)) {
      const err = apiFailure.cause.reasons[0];
      expect(err?._tag).toBe("Fail");
      if (err?._tag === "Fail") {
        expect(err.error).toMatchObject({
          code: "forbidden",
          status: 403,
          message: "Administrator access required",
        });
      }
    }

    const validationFailure = await Effect.runPromiseExit(
      executeRemoteOperation(
        "https://api.example.test",
        "credential",
        operation,
        { tenantId: "org" },
      ).pipe(Effect.provide(layer)),
    );
    expect(Exit.isFailure(validationFailure)).toBe(true);
    expect(spy).toHaveBeenCalledOnce();
  });

  it.each([
    {
      field: "nmae",
      operation: operationsById.createWorkspace,
      input: { tenantId: "org", name: "Design", nmae: "Design" },
    },
    {
      field: "statsu",
      operation: operationsById.listFeatures,
      input: { tenantId: "org", filters: { statsu: { eq: "done" } } },
    },
    { field: "tenantId", operation: operationsById.getModules, input: { tenantId: "org" } },
  ])("names the unknown field $field of $operation.id, and sends nothing", async ({ field, operation, input }) => {
    const { spy, layer } = mockHttpClient(() => Response.json({}));
    const refusal = await Effect.runPromise(
      executeRemoteOperation("https://api.example.test", "credential", operation, input).pipe(
        Effect.flip,
        Effect.provide(layer),
      ),
    );
    expect(refusal).toMatchObject({
      code: "invalid",
      message: expect.stringContaining(`"${field}"`),
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows CLI-only operations and rejects CLI-excluded operations before transport", async () => {
    const { spy, layer } = mockHttpClient(() =>
      Response.json({ id: "workspace", name: "Prototype" }),
    );

    const cliOnly = {
      ...operation,
      surfaces: { sdk: "Internal command transport only" },
    };
    const allowed = await Effect.runPromise(
      executeRemoteOperation(
        "https://api.example.test",
        "credential",
        cliOnly,
        { tenantId: "org", name: "Prototype" },
      ).pipe(Effect.provide(layer)),
    );
    expect(allowed).toMatchObject({ id: "workspace" });

    const excluded = {
      ...operation,
      surfaces: { cli: "Browser management interface only" },
    };
    const blocked = await Effect.runPromiseExit(
      executeRemoteOperation(
        "https://api.example.test",
        "credential",
        excluded,
        { tenantId: "org", name: "Prototype" },
      ).pipe(Effect.provide(layer)),
    );
    expect(Exit.isFailure(blocked)).toBe(true);
    if (Exit.isFailure(blocked)) {
      const err = blocked.cause.reasons[0];
      expect(err?._tag).toBe("Fail");
      if (err?._tag === "Fail") {
        expect(err.error.code).toBe("CLI_EXCLUDED");
      }
    }
    expect(spy).toHaveBeenCalledOnce();
  });
});

// writeFileString's mode only applies when the file is created, so a profile file that already
// existed with 0644 (an older CLI, a copy, a umask) kept a world-readable bearer token.
describe("writeCliProfile", () => {
  it("leaves the token file readable only by the owner, even when it already existed", async () => {
    const folder = mkdtempSync(join(tmpdir(), "cli-profiles-"));
    try {
      const file = join(folder, "prod.json");
      writeFileSync(file, "{}\n");
      chmodSync(file, 0o644);
      await Effect.runPromise(
        writeCliProfile("prod", { url: "https://cp.example.com", token: "secret-token" }).pipe(
          Effect.provideService(ProfileFolder, folder),
          Effect.provide(NodeServices.layer),
        ),
      );
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
