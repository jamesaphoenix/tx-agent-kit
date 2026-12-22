import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer } from "effect";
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

export const AutomationLayer = Layer.mergeAll(
  AutomationsQuery.layer,
  AutomationHistoryQuery.layer,
  CreateAutomationCommand.layer,
  PauseAutomationCommand.layer,
);
