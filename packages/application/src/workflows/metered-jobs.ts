import { Metering, priceUsage } from "@domains/credits";
import { NativeJobs } from "@domains/native-jobs";
import {
  failure,
  type DatabaseEnv,
  type JsonObject,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { withTenantLayer } from "../platform/context";
import { NativeTenantServices } from "../platform/layers";
import { loadNativeDispatchScoped } from "./native-jobs";

/** What a running metered job asks for. */
export type NativeMeterCommand =
  | {
      readonly action: "allocate";
      readonly actionId: string;
      readonly operation: string;
      readonly maxCredits: number;
    }
  | { readonly action: "claim" | "uncertain"; readonly actionId: string }
  | {
      readonly action: "record";
      readonly actionId: string;
      readonly claimToken: string;
      readonly providerReference: string;
      readonly providerCostUsd: string;
      readonly result: JsonObject;
    }
  | {
      readonly action: "pause";
      readonly requestedBudgetCredits: number;
      readonly checkpoint: JsonObject;
    }
  | { readonly action: "checkpoint"; readonly checkpoint: JsonObject };

/** Execute a metered native command within a single resolved tenant placement and scoped Layer. */
export function executeNativeMeter(
  env: DatabaseEnv,
  message: NativeMessage,
  command: NativeMeterCommand,
) {
  return withTenantLayer(
    env,
    message.tenantId,
    NativeTenantServices,
    (placement) =>
      Effect.gen(function* () {
        const { job, event } = yield* loadNativeDispatchScoped(
          message,
          placement,
        );
        if (
          event.type !== "native.requested" ||
          job.billingMode !== "metered" ||
          !["ready", "awaiting_approval"].includes(job.status)
        )
          return yield* failure(
              "conflict",
              "Metering requires a runnable metered native job",
            );
        const meteringService = yield* Metering;
        const nativeJobs = yield* NativeJobs;
        const budget = yield* meteringService.get(job.id);
        switch (command.action) {
          case "allocate":
            return {
              type: "action" as const,
              value: yield* meteringService.allocate(
                job.id,
                command.actionId,
                command.operation,
                command.maxCredits,
              ),
            };
          case "claim":
            return {
              type: "action" as const,
              value: yield* meteringService.claim(job.id, command.actionId),
            };
          case "record": {
            const cost = yield* priceUsage(
              command.providerCostUsd,
              budget.policy,
            );
            return {
              type: "action" as const,
              value: yield* meteringService.record(
                job.id,
                command.actionId,
                command.claimToken,
                {
                  credits: cost.chargedCredits,
                  providerReference: command.providerReference,
                  providerCostUsd: cost.providerCostUsd,
                  result: command.result,
                },
              ),
            };
          }
          case "uncertain":
            yield* meteringService.uncertain(job.id, command.actionId);
            return {
              type: "budget" as const,
              value: yield* meteringService.get(job.id),
            };
          case "pause": {
            const request = yield* meteringService.requestIncrease(
              job.id,
              budget.limitCredits + command.requestedBudgetCredits,
            );
            yield* nativeJobs.checkpoint(job.id, command.checkpoint, true);
            return { type: "request" as const, value: request };
          }
          case "checkpoint":
            return {
              type: "job" as const,
              value: yield* nativeJobs.checkpoint(job.id, command.checkpoint),
            };
        }
      }),
  );
}

export type NativeMeterResult = Effect.Success<
  ReturnType<typeof executeNativeMeter>
>;

export const approveNativeBudget = (input: {
  readonly jobId: string;
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly newBudgetCredits: number;
  readonly actorId: string;
}) =>
  Effect.gen(function* () {
    const meteringService = yield* Metering;
    const request = yield* meteringService.request(input.requestId);
    const job = yield* (yield* NativeJobs).get(input.jobId);
    // A pause writes the budget request before the job checkpoint. Approving in between
    // would leave the job awaiting approval behind an already active budget.
    if (request.status === "pending" && job.status !== "awaiting_approval")
      return yield* failure(
        "conflict",
        "The job has not paused for this budget request yet",
      );
    const budget = yield* meteringService.approve({
      jobId: input.jobId,
      id: input.requestId,
      expectedRevision: input.expectedRevision,
      newBudgetCredits: input.newBudgetCredits,
      actorId: input.actorId,
    });
    yield* (yield* NativeJobs).resume(input.jobId, input.requestId);
    return budget;
  });

export const reconcileNativeUsage = (input: {
  readonly jobId: string;
  readonly actionId: string;
  readonly actualCredits: number;
  readonly evidence: string;
  readonly actorId: string;
}) =>
  Effect.gen(function* () {
    const meteringService = yield* Metering;
    const nativeJobs = yield* NativeJobs;
    // Closing an ended job's budget marks its interrupted calls uncertain, so they can be priced.
    if (nativeJobs.isTerminal((yield* nativeJobs.get(input.jobId)).status))
      yield* meteringService.close(input.jobId);
    yield* meteringService.reconcile({
      jobId: input.jobId,
      actionId: input.actionId,
      actualCredits: input.actualCredits,
      evidence: input.evidence,
      actorId: input.actorId,
    });
    const job = yield* nativeJobs.get(input.jobId);
    if (nativeJobs.isTerminal(job.status))
      return yield* meteringService.close(input.jobId);
    const budget = yield* meteringService.get(input.jobId);
    if (budget.status === "active")
      yield* nativeJobs.resume(input.jobId, `reconcile:${input.actionId}`);
    return budget;
  });

export const rejectNativeBudget = (input: {
  readonly jobId: string;
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly actorId: string;
}) =>
  Effect.gen(function* () {
    const request = yield* (yield* Metering).reject(
      input.jobId,
      input.requestId,
      input.expectedRevision,
      input.actorId,
    );
    yield* (yield* NativeJobs).cancel(input.jobId);
    return request;
  });
