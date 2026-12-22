import {
  resolveTenant,
  sendPendingEmails,
  sweepAutomations,
  sweepCampaigns,
  type Actor,
} from "@tx-agent-kit/application";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import type { LocalApp } from "./local";

/** Does the worker's rounds once for local data: events, campaigns, automations and email. */
export const drainLocalJobs = (local: {
  readonly app: LocalApp;
  readonly env: AppEnv;
  readonly actor: Actor;
  readonly tenantId: string;
}) =>
  Effect.gen(function* () {
    const { tenantId } = local;
    const events = yield* local.app.execute(
      "drainJobs",
      { tenantId },
      local.actor,
    );
    const { database } = yield* resolveTenant(local.env, tenantId);
    yield* sweepCampaigns(database, local.env);
    yield* sweepAutomations(database, local.env);
    const emails = yield* sendPendingEmails(database, local.env);
    return { ...events, emailsSent: events.emailsSent + emails.sent };
  });
