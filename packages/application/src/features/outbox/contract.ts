import { DomainEventSchema } from "@domains/outbox/api";
import { Schema } from "effect";
import {
  contract,
  READ,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

export const drainJobs = contract("POST", {
  id: "drainJobs",
  group: "jobs",
  command: "jobs drain",
  path: "/api/organizations/:tenantId/jobs/drain",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  output: Schema.Struct({
    delivered: Schema.Int,
    failed: Schema.Int,
    emailsSent: Schema.Int,
  }),
});

export const listJobs = contract("GET", {
  id: "listJobs",
  group: "jobs",
  command: "jobs list",
  path: "/api/organizations/:tenantId/jobs",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(DomainEventSchema),
});

export const jobsContracts = [drainJobs, listJobs] as const;
export const jobsGroup = signedInGroup("jobs", jobsContracts);
