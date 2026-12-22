import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const adminHandlers = HttpApiBuilder.group(EdgeApi, "admin", (handlers) =>
  handlers
    .handle("adminOrganizations", (req) => runAuthed(operationsById.adminOrganizations, req.query))
    .handle("getAdminFeedbackSummary", (req) =>
      runAuthed(operationsById.getAdminFeedbackSummary, req.query),
    )
    .handle("listAdminFeedbackItems", (req) =>
      runAuthed(operationsById.listAdminFeedbackItems, req.query),
    )
    .handle("getAdminFeedbackRankings", (req) =>
      runAuthed(operationsById.getAdminFeedbackRankings, req.query),
    )
    .handle("updateAdminFeedbackTriage", (req) =>
      runAuthed(operationsById.updateAdminFeedbackTriage, {
        ...req.params,
        ...req.payload,
      }),
    ),
);
