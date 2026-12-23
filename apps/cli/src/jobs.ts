import {
  operationsById,
  resolveTenant,
  sweepUntilDone,
  type RequestFields,
} from "@tx-agent-kit/application";
import { failure, type AppEnv } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import type { LocalSession } from "./local/session";

const decodeInput = Schema.decodeUnknownEffect(operationsById.drainJobs.input);

/** `jobs drain` where no worker runs. Also does what the worker does on a timer: campaigns, automations and email. */
export const drainLocalJobs = (
  execute: LocalSession["execute"],
  env: AppEnv,
  input: RequestFields,
) =>
  Effect.gen(function* () {
    const events = yield* execute("drainJobs", input);
    const { tenantId } = yield* decodeInput(input).pipe(
      Effect.mapError(({ message }) => failure("invalid", message)),
    );
    const { database } = yield* resolveTenant(env, tenantId);
    const { sent } = yield* sweepUntilDone(database, env);
    return { ...events, emailsSent: events.emailsSent + sent };
  });
