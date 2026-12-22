import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const nativeHandlers = HttpApiBuilder.group(EdgeApi, "native", (handlers) =>
  handlers
    .handle("nativeBudget", (req) =>
      runAuthed(operationsById.nativeBudget, { ...req.params }),
    )
    .handle("approveNativeBudget", (req) =>
      runAuthed(operationsById.approveNativeBudget, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("rejectNativeBudget", (req) =>
      runAuthed(operationsById.rejectNativeBudget, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("reconcileNativeUsage", (req) =>
      runAuthed(operationsById.reconcileNativeUsage, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("nativeDeliveries", (req) =>
      runAuthed(operationsById.nativeDeliveries, { ...req.params, ...req.query }),
    )
    .handle("replayNativeDelivery", (req) =>
      runAuthed(operationsById.replayNativeDelivery, { ...req.params }),
    )
    .handle("requestNativeJob", (req) =>
      runAuthed(operationsById.requestNativeJob, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("getNativeJob", (req) =>
      runAuthed(operationsById.getNativeJob, { ...req.params }),
    )
    .handle("listNativeJobs", (req) =>
      runAuthed(operationsById.listNativeJobs, { ...req.params, ...req.query }),
    )
    .handle("cancelNativeJob", (req) =>
      runAuthed(operationsById.cancelNativeJob, { ...req.params }),
    ),
);
