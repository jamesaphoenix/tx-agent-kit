import { Outbox } from "@tx-agent-kit/outbox";
import { Effect } from "effect";
import { inTenant } from "../../platform/context";
import { drainTenantEvents } from "../../workflows/event-jobs";
import { implement } from "../../platform/operation";
import * as contract from "./contract";

export const jobsOperations = {
  drainJobs: implement(contract.drainJobs, (c, i) =>
    drainTenantEvents(c.env, i.tenantId, 100).pipe(Effect.as({ ok: true })),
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
