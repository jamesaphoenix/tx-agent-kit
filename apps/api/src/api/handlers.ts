import type { createApplication } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Context, FileSystem, Layer, Path, Scheduler } from "effect";
import { Etag, HttpPlatform, HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./authentication";
import { adminHandlers } from "./admin";
import { keysHandlers } from "./api-keys";
import { authHandlers } from "./auth";
import { automationsHandlers } from "./automation";
import { billingHandlers } from "./billing";
import { campaignsHandlers } from "./campaigns";
import { creditsHandlers } from "./credits";
import { emailHandlers, emailPublicHandlers } from "./email";
import { featuresHandlers } from "./feature-board";
import { feedbackHandlers, feedbackPublicHandlers } from "./feedback";
import { healthHandlers } from "./health";
import { modulesPublicHandlers } from "./modules";
import { nativeHandlers } from "./native-jobs";
import { notificationsHandlers } from "./notifications";
import { invitesHandlers, membersHandlers, organizationsHandlers, permissionsHandlers, workspaceHandlers } from "./organization";
import { jobsHandlers } from "./outbox";
import { RequestValidationLive } from "./request-validation";
import { RequestApp } from "./run-operation";
import { webSettingsHandlers } from "./web-settings";
// scaffold:api-handler-imports

const SyncScheduler = Layer.succeed(
  Scheduler.Scheduler,
  new Scheduler.MixedScheduler("sync"),
);

const PlatformLayer = Layer.mergeAll(
  Path.layer,
  Etag.layer,
  HttpPlatform.layer.pipe(Layer.provideMerge(FileSystem.layerNoop({}))),
);

const AllHandlers = Layer.mergeAll(
  nativeHandlers,
  authHandlers,
  healthHandlers,
  organizationsHandlers,
  workspaceHandlers,
  membersHandlers,
  invitesHandlers,
  permissionsHandlers,
  creditsHandlers,
  featuresHandlers,
  notificationsHandlers,
  billingHandlers,
  jobsHandlers,
  feedbackPublicHandlers,
  feedbackHandlers,
  emailHandlers,
  emailPublicHandlers,
  keysHandlers,
  modulesPublicHandlers,
  webSettingsHandlers,
  adminHandlers,
  campaignsHandlers,
  automationsHandlers,
  // scaffold:all-handlers
);

// Build the router once when the Worker starts, never per request.
const ApiLayer = HttpApiBuilder.layer(EdgeApi).pipe(
  Layer.provide(AllHandlers),
  Layer.provide(AuthenticationLive),
  Layer.provide(RequestValidationLive),
  Layer.provide(PlatformLayer),
  Layer.provideMerge(SyncScheduler),
);

const { handler } = HttpRouter.toWebHandler(ApiLayer, { disableLogger: true });

/** Runs the operation that a request asks for. */
export async function handleOperation(
  request: Request,
  app: ReturnType<typeof createApplication>,
): Promise<Response> {
  const response = await handler(request, Context.make(RequestApp, app));
  // Effect refuses these two by itself, without the fields that every error has.
  if (response.status === 404 && response.body === null)
    return failureResponse("not_found", "There is no such operation.");
  if (response.status === 415) return failureResponse("invalid", await response.text(), 415);
  return response;
}
