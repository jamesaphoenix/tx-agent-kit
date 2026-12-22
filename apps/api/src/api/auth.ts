import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const authHandlers = HttpApiBuilder.group(EdgeApi, "auth", (handlers) =>
  handlers
    .handle("getCapabilities", (req) =>
      runAuthed(operationsById.getCapabilities, { ...req.query }),
    )
    .handle("identity", () => runAuthed(operationsById.identity, {})),
);
