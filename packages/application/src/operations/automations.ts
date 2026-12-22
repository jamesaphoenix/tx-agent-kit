import {
  Automation,
  AutomationListQuery,
  AutomationRun,
  AutomationRunListQuery,
  Automations,
} from "@tx-agent-kit/automation";
import { Effect, Schema } from "effect";
import { inTenant } from "../context";
import { op } from "../operation";
import {
  ID,
  Name,
  Ok,
  ResourceList,
  TenantList,
  toListQueryInput,
} from "./shared";
export const automationsOperations = {
  listAutomations: op(
    "listAutomations",
    "automations list",
    "GET",
    "/api/organizations/:tenantId/automations",
    TenantList,
    Schema.Array(Automation),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Automations.use((s) =>
          toListQueryInput(i, AutomationListQuery).pipe(
            Effect.flatMap((query) => s.listPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Automations.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      module: "automations",
    },
  ),
  createAutomation: op(
    "createAutomation",
    "automations create",
    "POST",
    "/api/organizations/:tenantId/automations",
    Schema.Struct({
      tenantId: ID,
      name: Name,
      action: Schema.Literal("notification"),
      intervalMs: Schema.Finite.pipe(
        Schema.check(Schema.isInt()),
        Schema.check(Schema.isGreaterThanOrEqualTo(60000)),
      ),
    }),
    Automation,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Automations.use((s) => s.create(i)),
        Automations.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      module: "automations",
    },
  ),
  pauseAutomation: op(
    "pauseAutomation",
    "automations pause",
    "PATCH",
    "/api/organizations/:tenantId/automations/:id",
    Schema.Struct({ tenantId: ID, id: ID, enabled: Schema.Boolean }),
    Ok,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Automations.use((s) => s.pause(i.id, i.enabled)),
        Automations.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      module: "automations",
    },
  ),
  automationHistory: op(
    "automationHistory",
    "automations history",
    "GET",
    "/api/organizations/:tenantId/automations/:id/runs",
    ResourceList,
    Schema.Array(AutomationRun),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Automations.use((s) =>
          toListQueryInput(i, AutomationRunListQuery).pipe(
            Effect.flatMap((query) => s.historyPage(i.id, query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Automations.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      module: "automations",
    },
  ),
};
