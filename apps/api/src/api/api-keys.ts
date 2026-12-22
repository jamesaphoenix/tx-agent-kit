import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const keysHandlers = HttpApiBuilder.group(EdgeApi, "keys", (handlers) =>
  handlers
    .handle("listApiKeys", (req) =>
      runAuthed(operationsById.listApiKeys, { ...req.params }),
    )
    .handle("createApiKey", (req) =>
      runAuthed(operationsById.createApiKey, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("revokeApiKey", (req) =>
      runAuthed(operationsById.revokeApiKey, { ...req.params }),
    ),
);
