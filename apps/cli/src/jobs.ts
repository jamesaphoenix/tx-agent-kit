import { resolveTenant, sweepUntilDone } from "@tx-agent-kit/application";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import type { LocalSession } from "./local/session";

/** Does all the work that waits for the worker once: events, campaigns, automations and email. */
export const drainLocalJobs = ({
  execute,
  env,
  tenantId,
}: {
  readonly execute: LocalSession["execute"];
  readonly env: AppEnv;
  readonly tenantId: string;
}) =>
  Effect.gen(function* () {
    const events = yield* execute("drainJobs", { tenantId });
    const { database } = yield* resolveTenant(env, tenantId);
    const { sent } = yield* sweepUntilDone(database, env);
    return { ...events, emailsSent: events.emailsSent + sent };
  });
