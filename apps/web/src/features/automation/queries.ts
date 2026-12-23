import { AppApi } from "@tx-agent-kit/application/api";
import { Layer } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { AutomationsTag } from "@/lib/query-tags";

export class AutomationsQuery extends UiHttpApi.QueryService<AutomationsQuery>()(
  "automations/List",
  {
    api: AppApi,
    client: AppClient,
    group: "automations",
    endpoint: "listAutomations",
    staleTime: "30 seconds",
    tags: [AutomationsTag],
  },
) {}

export class AutomationHistoryQuery extends UiHttpApi.QueryService<AutomationHistoryQuery>()(
  "automations/History",
  {
    api: AppApi,
    client: AppClient,
    group: "automations",
    endpoint: "automationHistory",
    staleTime: "15 seconds",
    tags: [AutomationsTag],
  },
) {}

export class CreateAutomationCommand extends UiHttpApi.CommandService<CreateAutomationCommand>()(
  "automations/Create",
  {
    api: AppApi,
    client: AppClient,
    group: "automations",
    endpoint: "createAutomation",
    invalidates: () => [AutomationsTag],
  },
) {}

export class PauseAutomationCommand extends UiHttpApi.CommandService<PauseAutomationCommand>()(
  "automations/Pause",
  {
    api: AppApi,
    client: AppClient,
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
