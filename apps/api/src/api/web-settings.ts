import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runPublic } from "./run-operation";

export const webSettingsHandlers = HttpApiBuilder.group(EdgeApi, "webSettings", (handlers) =>
  handlers.handle("getWebSettings", () => runPublic(operationsById.getWebSettings, {})),
);
