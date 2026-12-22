import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const automationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "automations",
  (handlers) =>
    handlers
      .handle("listAutomations", (req) =>
        runAuthed(operationsById.listAutomations, { ...req.params, ...req.query }),
      )
      .handle("createAutomation", (req) =>
        runAuthed(operationsById.createAutomation, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("pauseAutomation", (req) =>
        runAuthed(operationsById.pauseAutomation, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("automationHistory", (req) =>
        runAuthed(operationsById.automationHistory, { ...req.params, ...req.query }),
      ),
);
