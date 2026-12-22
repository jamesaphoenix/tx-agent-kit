import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const jobsHandlers = HttpApiBuilder.group(EdgeApi, "jobs", (handlers) =>
  handlers
    .handle("drainJobs", (req) =>
      runAuthed(operationsById.drainJobs, { ...req.params }),
    )
    .handle("listJobs", (req) =>
      runAuthed(operationsById.listJobs, { ...req.params, ...req.query }),
    ),
);
