import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runPublic } from "./run-operation";

export const healthHandlers = HttpApiBuilder.group(EdgeApi, "health", (handlers) =>
  handlers.handle("health", () => runPublic(operationsById.health, {})),
);
