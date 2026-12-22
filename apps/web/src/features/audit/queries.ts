import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { AuditTag } from "@/lib/query-tags";

export class AuditQuery extends UiHttpApi.QueryService<AuditQuery>()(
  "audit/Jobs",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "jobs",
    endpoint: "listJobs",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [AuditTag],
  },
) {}

export class DrainJobsCommand extends UiHttpApi.CommandService<DrainJobsCommand>()(
  "audit/DrainJobs",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "jobs",
    endpoint: "drainJobs",
    invalidates: () => [AuditTag],
  },
) {}

export const AuditLayer = Layer.mergeAll(
  AuditQuery.layer,
  DrainJobsCommand.layer,
);
