import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runPublic } from "./run-operation";

export const modulesPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "modulesPublic",
  (handlers) =>
    handlers.handle("getModules", () =>
      runPublic(operationsById.getModules, {}),
    ),
);
