import {
  makeAppClient,
  type AppClient as AppApiClient,
} from "@tx-agent-kit/application/api";
import { Context, Effect, Layer } from "effect";

export type AppClientShape = AppApiClient;

export class AppClient extends Context.Service<AppClient, AppClientShape>()(
  "@tx-agent-kit/web/lib/app-client/AppClient",
) {}

let activeTenantHeader: string | undefined;

export function setActiveTenantId(tenantId: string | null | undefined): void {
  activeTenantHeader = tenantId ?? undefined;
}

export function getActiveTenantId(): string | undefined {
  return activeTenantHeader;
}

export interface AppClientLiveOptions {
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly getTenantId?: (() => string | undefined) | undefined;
}

export function makeAppClientLive(
  options: AppClientLiveOptions = {},
): Layer.Layer<AppClient> {
  return Layer.effect(
    AppClient,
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

      return makeAppClient(baseUrl, { fetch: wrappedFetch });
    }),
  );
}

export const AppClientLive: Layer.Layer<AppClient> = makeAppClientLive();
