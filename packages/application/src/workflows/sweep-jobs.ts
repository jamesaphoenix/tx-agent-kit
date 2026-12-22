import type { DatabaseBinding, EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { sweepAutomations } from "./automation-jobs";
import { sendPendingEmails, sweepCampaigns } from "./email-jobs";

/**
 * Runs the sweeps until there is nothing left to do, for a command that runs once.
 * Each sweep takes one batch and leaves the rest for the worker's next run.
 */
export const sweepUntilDone = (database: DatabaseBinding, env: EdgeEnv) =>
  Effect.gen(function* () {
    yield* Effect.repeat(sweepCampaigns(database, env), {
      until: ({ advanced }) => advanced === 0,
    });
    yield* Effect.repeat(sweepAutomations(database, env), {
      until: ({ ran }) => ran === 0,
    });
    let sent = 0;
    while (true) {
      const batch = yield* sendPendingEmails(database, env);
      if (batch.sent + batch.dropped === 0) return { sent };
      sent += batch.sent;
    }
  });
