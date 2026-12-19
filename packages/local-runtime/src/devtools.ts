import * as DevToolsHeadless from "@effect/ui-devtools/DevToolsHeadless";
import type * as Layer from "effect/Layer";
import type * as MessageLog from "effect/ui/MessageLog";

export const DEFAULT_DEVTOOLS_SERVER_URL = "http://127.0.0.1:4774";

export interface TerminalDevToolsOptions {
  readonly server?: string | undefined;
  readonly host?: MessageLog.WireHost | undefined;
  readonly size?: number | undefined;
  readonly maxEntryBytes?: number | undefined;
}

/**
 * Resolves the DevTools server origin (without trailing `/mcp`) for headless
 * and `@effect/ui-opentui` terminal apps so their logs stream into the same
 * browser inspector and MCP server as the web app.
 */
export function resolveDevToolsServerUrl(explicit?: string): string {
  const raw =
    explicit?.trim() ||
    process.env.EFFECT_UI_DEVTOOLS_URL?.trim() ||
    (process.env.EFFECT_UI_DEVTOOLS_PORT?.trim()
      ? `http://127.0.0.1:${process.env.EFFECT_UI_DEVTOOLS_PORT.trim()}`
      : DEFAULT_DEVTOOLS_SERVER_URL);
  return raw.replace(/\/mcp\/?$/, "").replace(/\/+$/, "");
}

/**
 * Provides `DevToolsHeadless.layer` pointed at the worktree's Effect UI
 * DevTools server so `@effect/ui-opentui` terminal apps stream their logs
 * into the same browser inspector and MCP server.
 */
export function terminalDevToolsLayer(
  options?: TerminalDevToolsOptions,
): Layer.Layer<never> {
  return DevToolsHeadless.layer({
    server: resolveDevToolsServerUrl(options?.server),
    ...(options?.host !== undefined ? { host: options.host } : {}),
    ...(options?.size !== undefined ? { size: options.size } : {}),
    ...(options?.maxEntryBytes !== undefined
      ? { maxEntryBytes: options.maxEntryBytes }
      : {}),
  });
}
