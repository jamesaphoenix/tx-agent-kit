import { Effect, Schema } from "effect";
import { Command, Component, Mount } from "effect/ui";

/**
 * Pure Effect UI Mount that focuses an input element on mount (after microtask
 * so route transitions and top-layer dialogs have settled).
 */
export const AutoFocusMount = Mount.make(
  "ui/AutoFocus",
  { args: { enabled: Schema.optional(Schema.Boolean) } },
  (node, { enabled }) =>
    Effect.sync(() => {
      if (enabled !== false && node instanceof HTMLElement) {
        queueMicrotask(() => {
          if (node.isConnected) {
            node.focus();
          }
        });
      }
      return Component.noop;
    }),
);

/**
 * Focuses an input or interactive element by DOM id (e.g. advancing to the next
 * empty field on Enter or focusing the first invalid field on validation error).
 */
export const FocusElementCommand = Command.make(
  "ui/FocusElement",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const el = document.getElementById(id);
        if (el instanceof HTMLElement) {
          el.focus();
        }
      }
      return Component.noop;
    }),
);
