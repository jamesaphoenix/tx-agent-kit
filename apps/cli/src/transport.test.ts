import { Effect, Exit, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { describe, expect, it, vi } from "vitest";
import { operations } from "@tx-agent-kit/application";
import { executeRemoteOperation } from "./transport";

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
        "https://api.example.test/api/organizations/org%2Fone/workspaces",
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
        { tenantId: "org/one", name: "Prototype" },
      ).pipe(Effect.provide(layer)),
    );

    expect(result).toMatchObject({ id: "workspace" });
    expect(spy).toHaveBeenCalledOnce();
  });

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
