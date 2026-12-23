import type { JsonObject, JsonValue } from "@tx-agent-kit/runtime";
import type { NativeTarget } from "@tx-agent-kit/runtime";
import { setTimeout } from "node:timers/promises";
import type { PaidAction } from "./metered";
export interface JobContext {
  checkpoint: JsonObject;
  saveCheckpoint: (value: JsonObject) => Promise<void>;
  paid: (action: PaidAction) => Promise<JsonObject>;
  job: { id: string; tenantId: string; deadlineAt: number };
  input: JsonObject;
  signal: AbortSignal;
  heartbeat: (details?: JsonValue) => void;
}
export type NativeHandler = (context: JobContext) => Promise<JsonObject>;
/** Register project rendering tools and agent SDK calls here. No provider is called by smoke. */
export const registrations: Record<
  NativeTarget,
  Record<string, NativeHandler>
> = {
  rendering: {
    "metered-smoke": meteredSmoke,
    smoke: async () => ({ ok: true, target: "rendering" }),
  },
  "agent-runtime": {
    "metered-smoke": meteredSmoke,
    smoke: async () => ({ ok: true, target: "agent-runtime" }),
  },
};

export function registeredHandler(target: NativeTarget, kind: string) {
  const handlers = registrations[target];
  return handlers && Object.hasOwn(handlers, kind) ? handlers[kind] : undefined;
}

/** Pays for three calls. Each takes as long as `input.milliseconds` says, like a real provider's. */
async function meteredSmoke(context: JobContext): Promise<JsonObject> {
  const milliseconds = Number(context.input.milliseconds ?? 0);
  const results: JsonObject[] = [];
  for (let index = 0; index < 3; index++) {
    const result = await context.paid({
      actionId: `fake:${index}`,
      operation: "fake-render",
      maxCredits: 10,
      execute: async () => {
        await setTimeout(milliseconds, undefined, { signal: context.signal });
        return {
          providerReference: `fake:${context.job.id}:${index}`,
          providerCostUsd: "0.005",
          result: { index, rendered: true },
        };
      },
    });
    results.push(result);
    await context.saveCheckpoint({ next: index + 1 });
  }
  return { results };
}
