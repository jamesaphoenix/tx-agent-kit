import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const notificationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "notifications",
  (handlers) =>
    handlers.handle("readNotification", (req) =>
      runAuthed(operationsById.readNotification, {
        ...req.params,
        ...req.payload,
      }),
    ),
);
