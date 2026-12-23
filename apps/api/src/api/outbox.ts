import { operationsById } from "@tx-agent-kit/application";
import { AppApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const jobsHandlers = HttpApiBuilder.group(AppApi, "jobs", (handlers) =>
  handlers
    .handle("drainJobs", (req) =>
      runAuthed(operationsById.drainJobs, { ...req.params }),
    )
    .handle("listJobs", (req) =>
      runAuthed(operationsById.listJobs, { ...req.params, ...req.query }),
    ),
);
