import {
  BudgetRequestSchema,
  JobBudgetSchema,
  MeteredActionPublicSchema,
  MeteredActionSchema,
  Metering,
  priceUsage,
} from "@tx-agent-kit/credits";
import { NativeJobSchema, NativeJobs } from "@tx-agent-kit/native-jobs";
import {
  failure,
  type DatabaseEnv,
  type DomainError,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inTenant, withTenantLayer } from "./context";
import { NativeTenantServices, meteringLayer } from "./layers";
import { loadNativeDispatchScoped } from "./native-jobs";

export { meteringLayer };
export { MeteredActionPublicSchema };

export const metering = <A>(
  env: DatabaseEnv,
  tenantId: string,
  action: (service: typeof Metering.Service) => Effect.Effect<A, DomainError>,
) => inTenant(env, tenantId, Metering.use(action), meteringLayer);

export const JobBudget = JobBudgetSchema;
export const MeteredAction = MeteredActionSchema;
export const BudgetRequest = BudgetRequestSchema;

export const NativeMeterCommand = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("allocate"),
    actionId: Schema.String,
    operation: Schema.String,
    maxCredits: Schema.Int,
  }),
  Schema.Struct({ action: Schema.Literal("claim"), actionId: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("record"),
    actionId: Schema.String,
    claimToken: Schema.String,
    providerReference: Schema.String,
    providerCostUsd: Schema.String,
    result: Schema.JsonObject,
  }),
  Schema.Struct({
    action: Schema.Literal("uncertain"),
    actionId: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("pause"),
    requestedBudgetCredits: Schema.Int,
    checkpoint: Schema.JsonObject,
  }),
  Schema.Struct({
    action: Schema.Literal("checkpoint"),
    checkpoint: Schema.JsonObject,
  }),
]);

/** Execute a metered native command within a single resolved tenant placement and scoped Layer. */
export function executeNativeMeter(
  env: DatabaseEnv,
  message: NativeMessage,
  command: typeof NativeMeterCommand.Type,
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

/** The native bridge's "meter" response body, as the native host reads it back. */
export const NativeMeterResultSchema: Schema.Decoder<NativeMeterResult> = Schema.Union([
  Schema.Struct({ type: Schema.Literal("action"), value: MeteredActionSchema }),
  Schema.Struct({ type: Schema.Literal("budget"), value: JobBudgetSchema }),
  Schema.Struct({ type: Schema.Literal("request"), value: BudgetRequestSchema }),
  Schema.Struct({ type: Schema.Literal("job"), value: NativeJobSchema }),
]);
