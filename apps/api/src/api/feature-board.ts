import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const featuresHandlers = HttpApiBuilder.group(
  EdgeApi,
  "features",
  (handlers) =>
    handlers
      .handle("listFeatures", (req) =>
        runAuthed(operationsById.listFeatures, { ...req.params, ...req.query }),
      )
      .handle("createFeature", (req) =>
        runAuthed(operationsById.createFeature, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("voteFeature", (req) =>
        runAuthed(operationsById.voteFeature, { ...req.params }),
      )
      .handle("setFeatureStatus", (req) =>
        runAuthed(operationsById.setFeatureStatus, {
          ...req.params,
          ...req.payload,
        }),
      ),
);
