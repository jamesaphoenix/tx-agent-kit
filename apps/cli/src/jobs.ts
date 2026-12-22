import {
  resolveTenant,
  sendPendingEmails,
  sweepAutomations,
  sweepCampaigns,
} from "@tx-agent-kit/application";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import type { LocalSession } from "./local/session";

/** Does the worker's rounds once for local data: events, campaigns, automations and email. */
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
    yield* sweepCampaigns(database, env);
    yield* sweepAutomations(database, env);
    const emails = yield* sendPendingEmails(database, env);
    return { ...events, emailsSent: events.emailsSent + emails.sent };
  });
