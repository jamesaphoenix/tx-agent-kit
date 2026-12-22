import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const campaignsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "campaigns",
  (handlers) =>
    handlers
      .handle("listCampaigns", (req) =>
        runAuthed(operationsById.listCampaigns, { ...req.params, ...req.query }),
      )
      .handle("createCampaign", (req) =>
        runAuthed(operationsById.createCampaign, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("enrollCampaign", (req) =>
        runAuthed(operationsById.enrollCampaign, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("cancelCampaign", (req) =>
        runAuthed(operationsById.cancelCampaign, { ...req.params }),
      ),
);
