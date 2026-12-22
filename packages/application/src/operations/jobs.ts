import { DomainEvent, Outbox } from "@tx-agent-kit/outbox";
import { Effect, Schema } from "effect";
import { inTenant } from "../context";
import { drainTenantEvents } from "../event-jobs";
import { op } from "../operation";
import { Ok, Tenant } from "./shared";

export const jobsOperations = {
  drainJobs: op(
    "drainJobs",
    "jobs drain",
    "POST",
    "/api/organizations/:tenantId/jobs/drain",
    Tenant,
    Ok,
    (c, i) =>
      drainTenantEvents(c.env, i.tenantId, 100).pipe(Effect.as({ ok: true })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  listJobs: op(
    "listJobs",
    "jobs list",
    "GET",
    "/api/organizations/:tenantId/jobs",
    Tenant,
    Schema.Array(DomainEvent),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Outbox.use((s) => s.listEvents(100)),
        Outbox.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
};
