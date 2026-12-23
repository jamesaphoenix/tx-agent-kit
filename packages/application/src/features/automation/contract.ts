import {
  AutomationListQuery,
  AutomationRunListQuery,
  AutomationRunSchema,
  AutomationSchema,
  CreateAutomationInput,
} from "@domains/automation/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  bodyContract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

export const listAutomations = listContract({
  id: "listAutomations",
  group: "automations",
  command: "automations list",
  path: "/api/organizations/:tenantId/automations",
  access: "admin",
  effects: READ,
  module: "automations",
  params: tenantParams,
  query: AutomationListQuery,
  item: AutomationSchema,
});

export const createAutomation = bodyContract("POST", {
  id: "createAutomation",
  group: "automations",
  command: "automations create",
  path: "/api/organizations/:tenantId/automations",
  access: "admin",
  effects: WRITE,
  module: "automations",
  params: tenantParams,
  body: Schema.Struct({
    ...CreateAutomationInput.fields,
    action: Schema.Literal("notification"),
  }),
  output: AutomationSchema,
});

export const pauseAutomation = bodyContract("PATCH", {
  id: "pauseAutomation",
  group: "automations",
  command: "automations pause",
  path: "/api/organizations/:tenantId/automations/:id",
  access: "admin",
  effects: WRITE,
  module: "automations",
  params: resourceParams,
  body: Schema.Struct({ enabled: Schema.Boolean }),
  output: ApiOkSchema,
});

export const automationHistory = listContract({
  id: "automationHistory",
  group: "automations",
  command: "automations history",
  path: "/api/organizations/:tenantId/automations/:id/runs",
  access: "admin",
  effects: READ,
  module: "automations",
  params: resourceParams,
  query: AutomationRunListQuery,
  item: AutomationRunSchema,
});

export const automationsContracts = [
  listAutomations,
  createAutomation,
  pauseAutomation,
  automationHistory,
] as const;
export const automationsGroup = signedInGroup("automations", automationsContracts);
