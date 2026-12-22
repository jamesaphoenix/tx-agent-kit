import { Outbox } from "@domains/outbox";
import { Effect } from "effect";
import { inTenant, resolveTenant } from "../../platform/context";
import { implement } from "../../platform/operation";
import { sendPendingEmails } from "../../workflows/email-jobs";
import { deliverWorkerEvents } from "../../workflows/outbox-jobs";
import * as contract from "./contract";

export const jobsOperations = {
  drainJobs: implement(contract.drainJobs, (c, i) =>
    Effect.gen(function* () {
      const { database } = yield* resolveTenant(c.env, i.tenantId);
      const events = yield* deliverWorkerEvents(c.env, database, i.tenantId);
      const emails = yield* sendPendingEmails(database, c.env, i.tenantId);
      return { ...events, emailsSent: emails.sent };
    }),
  ),
  listJobs: implement(contract.listJobs, (c, i) =>
    inTenant(
      c.env,
      i.tenantId,
      Outbox.use((s) => s.listEvents(100)),
      Outbox.Live,
    ),
  ),
};
