import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { AutomationsTag } from "@/lib/query-tags";

export class AutomationsQuery extends UiHttpApi.QueryService<AutomationsQuery>()(
  "automations/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "listAutomations",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "30 seconds",
    tags: [AutomationsTag],
  },
) {}

export class AutomationHistoryQuery extends UiHttpApi.QueryService<AutomationHistoryQuery>()(
  "automations/History",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "automationHistory",
    args: { tenantId: Schema.String, id: Schema.String },
    request: ({ tenantId, id }) => ({ params: { tenantId, id }, query: {} }),
    staleTime: "15 seconds",
    tags: [AutomationsTag],
  },
) {}

export class CreateAutomationCommand extends UiHttpApi.CommandService<CreateAutomationCommand>()(
  "automations/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "createAutomation",
    invalidates: () => [AutomationsTag],
  },
) {}

export class PauseAutomationCommand extends UiHttpApi.CommandService<PauseAutomationCommand>()(
  "automations/Pause",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "pauseAutomation",
    invalidates: () => [AutomationsTag],
  },
) {}

export const AutomationsLayer = Layer.mergeAll(
  AutomationsQuery.layer,
  AutomationHistoryQuery.layer,
  CreateAutomationCommand.layer,
  PauseAutomationCommand.layer,
);
