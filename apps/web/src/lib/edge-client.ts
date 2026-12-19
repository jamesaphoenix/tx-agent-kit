import {
  makeEdgeClient,
  type EdgeClient as EdgeApiClient,
} from "@tx-agent-kit/application/api";
import { Context, Effect, Layer } from "effect";

export type EdgeClientShape = EdgeApiClient;

export class EdgeClient extends Context.Service<EdgeClient, EdgeClientShape>()(
  "@tx-agent-kit/web/lib/edge-client/EdgeClient",
) {}

let activeTenantHeader: string | undefined;

export function setActiveTenantId(tenantId: string | null | undefined): void {
  activeTenantHeader = tenantId ?? undefined;
}

export function getActiveTenantId(): string | undefined {
  return activeTenantHeader;
}

export interface EdgeClientLiveOptions {
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly getTenantId?: (() => string | undefined) | undefined;
}

export function makeEdgeClientLive(
  options: EdgeClientLiveOptions = {},
): Layer.Layer<EdgeClient> {
  return Layer.effect(
    EdgeClient,
    Effect.suspend(() => {
      const baseUrl =
        options.baseUrl ??
        (typeof window !== "undefined" && window.location?.origin
          ? window.location.origin
          : "http://127.0.0.1:4000");
      const baseFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
      const resolveTenantId = options.getTenantId ?? getActiveTenantId;

      const wrappedFetch: typeof globalThis.fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        const tenantId = resolveTenantId();
        if (tenantId && !headers.has("x-tenant-id")) {
          headers.set("x-tenant-id", tenantId);
        }
        return baseFetch(input, {
          ...init,
          credentials: "include",
          headers,
        });
      };

      return makeEdgeClient(baseUrl, { fetch: wrappedFetch });
    }),
  );
}

export const EdgeClientLive: Layer.Layer<EdgeClient> = makeEdgeClientLive();
