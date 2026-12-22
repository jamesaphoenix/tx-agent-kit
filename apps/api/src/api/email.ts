import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed, runPublic } from "./run-operation";

export const emailHandlers = HttpApiBuilder.group(EdgeApi, "email", (handlers) =>
  handlers
    .handle("getEmailDeliveryStatus", (req) =>
      runAuthed(operationsById.getEmailDeliveryStatus, { ...req.params }),
    )
    .handle("emailPreviews", (req) =>
      runAuthed(operationsById.emailPreviews, { ...req.params, ...req.query }),
    )
    .handle("emailPreferences", (req) =>
      runAuthed(operationsById.emailPreferences, { ...req.params }),
    )
    .handle("setEmailPreferences", (req) =>
      runAuthed(operationsById.setEmailPreferences, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

export const emailPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "emailPublic",
  (handlers) =>
    handlers
      .handle("unsubscribe", (req) =>
        runPublic(operationsById.unsubscribe, { ...req.params }),
      ),
);
