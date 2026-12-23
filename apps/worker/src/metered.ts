import { Data } from "effect";
import type { JsonObject } from "@tx-agent-kit/runtime";
import type {
  NativeMeterCommand,
  NativeMeterResult,
} from "@tx-agent-kit/application";
export type Meter = (
  command: NativeMeterCommand,
) => Promise<NativeMeterResult>;
export interface PaidAction {
  actionId: string;
  operation: string;
  maxCredits: number;
  execute: () => Promise<{
    providerReference: string;
    providerCostUsd: string;
    result: JsonObject;
  }>;
}
export class BudgetPaused extends Data.TaggedError("BudgetPaused")<{
  readonly message: string;
}> {
  constructor(message = "Budget approval required") {
    super({ message });
  }
}
/**
 * An action ID identifies one logical paid call across every activity retry. `warn` hears why a call
 * that may have cost money was not marked as uncertain. The end of its job marks it as well.
 */
export function paidActions(
  meter: Meter,
  checkpoint: () => JsonObject,
  warn: (actionId: string, error: Error) => Promise<void> | void,
) {
  return async (action: PaidAction): Promise<JsonObject> => {
    const allocation = await meter({
      action: "allocate",
      actionId: action.actionId,
      operation: action.operation,
      maxCredits: action.maxCredits,
    });
    if (allocation.type !== "action")
      throw new Error("Invalid allocation response");
    if (!allocation.value) {
      // The checkpoint describes the next logical action, never an in-flight provider request.
      await meter({
        action: "pause",
        requestedBudgetCredits: action.maxCredits,
        checkpoint: checkpoint(),
      });
      throw new BudgetPaused("Budget approval required");
    }
    if (allocation.value.state === "recorded" && allocation.value.result)
      return allocation.value.result;
    const claim = await meter({ action: "claim", actionId: action.actionId });
    if (claim.type !== "action" || !claim.value)
      throw new Error("Invalid action claim");
    try {
      const evidence = await action.execute();
      const recorded = await meter({
        action: "record",
        actionId: action.actionId,
        claimToken: claim.value.claimToken,
        ...evidence,
      });
      if (recorded.type !== "action" || !recorded.value?.result)
        throw new Error("Missing recorded action result");
      return recorded.value.result;
    } catch (error) {
      // A started provider call may have spent money, even if its response was lost.
      await meter({ action: "uncertain", actionId: action.actionId }).catch(
        (failure: Error) => warn(action.actionId, failure),
      );
      throw error;
    }
  };
}
