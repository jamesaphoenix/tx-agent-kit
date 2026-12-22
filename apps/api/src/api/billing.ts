import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { fromPath, runAuthed } from "./run-operation";

export const billingHandlers = HttpApiBuilder.group(EdgeApi, "billing", (handlers) =>
  handlers.handleAll({
    getSubscription: fromPath(operationsById.getSubscription),
    getBillingCapabilities: fromPath(operationsById.getBillingCapabilities),
    checkout: fromPath(operationsById.checkout),
    portal: fromPath(operationsById.portal),
    topup: fromPath(operationsById.topup),
    getRecharge: fromPath(operationsById.getRecharge),
    updateRecharge: ({ params, payload }) =>
      runAuthed(operationsById.updateRecharge, { ...params, ...payload }),
    getStripePublicKey: fromPath(operationsById.getStripePublicKey),
    billingHistory: fromPath(operationsById.billingHistory),
  }),
);
