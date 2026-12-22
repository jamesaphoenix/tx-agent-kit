import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  createApplication,
  operations,
  operationsById,
  type Operation,
} from "@tx-agent-kit/application";
import {
  Authentication,
  EdgeApi,
  Principal,
} from "@tx-agent-kit/application/api";
import { createMcpFetchHandler } from "@tx-agent-kit/mcp";
import {
  openNodeAppEnv,
  traceCarrier,
  type AppEnv,
  type NodeAppEnvOverrides,
} from "@tx-agent-kit/runtime";
import {
  AuthenticationError,
  UnavailableError,
  ValidationError,
  toHttpError,
} from "@tx-agent-kit/runtime/errors";
import { Array as Arr, Context, Effect, FileSystem, Layer, Path, Scheduler, Schema } from "effect";
import {
  Etag,
  HttpPlatform,
  HttpRouter,
  HttpServerRequest,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
} from "node:http";
import { extname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { nativeBridge, type NativeBridgeEnv } from "./native-bridge";
import { handlePrivateFeedback } from "./private-feedback";
import { handleStripeWebhook } from "./stripe-webhook";
import { observeHttp } from "./telemetry";
// scaffold:api-handler-imports

export type ApiEnv = NativeBridgeEnv;

const RequestApp = Context.Reference<
  ReturnType<typeof createApplication> | undefined
>("@tx-agent-kit/api/index/RequestApp", { defaultValue: () => undefined });

const requireRequestApp = Effect.flatMap(RequestApp, (app) =>
  app
    ? Effect.succeed(app)
    : Effect.fail(
        new UnavailableError({ message: "Application context unavailable." }),
      ),
);

const runPublic = <Op extends Operation>(
  operation: Op,
  input: Op["input"]["Type"],
) =>
  Effect.flatMap(requireRequestApp, (app) =>
    app.invoke(operation, input).pipe(Effect.mapError(toHttpError)),
  );

const runAuthed = <Op extends Operation>(
  operation: Op,
  input: Op["input"]["Type"],
) =>
  Effect.flatMap(requireRequestApp, (app) =>
    Effect.flatMap(Principal, (actor) =>
      app
        .invoke(operation, input, actor, { preAuthenticated: true })
        .pipe(Effect.mapError(toHttpError)),
    ),
  );

interface ParsedListQuery {
  readonly limit?: number;
  readonly cursor?: string;
  readonly offset?: number;
  readonly sortBy?: string;
  readonly sortOrder?: "asc" | "desc";
}

const parseListQueryFromRequest = Effect.gen(function* () {
  const req = yield* HttpServerRequest.HttpServerRequest;
  const searchParams = new URL(req.url, "http://localhost").searchParams;
  const out: { -readonly [K in keyof ParsedListQuery]: ParsedListQuery[K] } = {};
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit)) {
      return yield* new ValidationError({
        message: "limit must be a positive integer",
      });
    }
    const parsed = Number(rawLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
      return yield* new ValidationError({
        message: "limit must be between 1 and 100",
      });
    }
    out.limit = parsed;
  }
  const rawCursor = searchParams.get("cursor");
  if (rawCursor !== null) out.cursor = rawCursor;
  const rawOffset = searchParams.get("offset");
  if (rawOffset !== null) {
    if (!/^\d+$/.test(rawOffset)) {
      return yield* new ValidationError({
        message: "offset must be a non-negative integer",
      });
    }
    const parsed = Number(rawOffset);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 10000) {
      return yield* new ValidationError({
        message: "offset must be between 0 and 10000",
      });
    }
    out.offset = parsed;
  }
  const rawSortBy = searchParams.get("sortBy");
  if (rawSortBy !== null) out.sortBy = rawSortBy;
  const rawSortOrder = searchParams.get("sortOrder");
  if (rawSortOrder !== null) {
    if (rawSortOrder !== "asc" && rawSortOrder !== "desc") {
      return yield* new ValidationError({
        message: "sortOrder must be asc or desc",
      });
    }
    out.sortOrder = rawSortOrder;
  }
  return out;
});

/** A list route merges its path params with the parsed query string; the operation's input schema checks the merge. */
const listInput = <Op extends Operation>(operation: Op, merged: object) =>
  Schema.decodeUnknownEffect(Schema.toType(operation.input))(merged).pipe(
    Effect.mapError((error) => new ValidationError({ message: error.message })),
  );

const runPublicList = <Op extends Operation>(operation: Op, base: object) =>
  parseListQueryFromRequest.pipe(
    Effect.flatMap((query) => listInput(operation, { ...base, ...query })),
    Effect.flatMap((input) => runPublic(operation, input)),
  );

const runAuthedList = <Op extends Operation>(
  operation: Op,
  base: object,
  queryDef?: {
    readonly fromSearchParams: (
      input: URLSearchParams | string,
    ) => Effect.Effect<object, { readonly message: string }>;
  },
) =>
  queryDef
    ? Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest;
        const parsed = yield* queryDef
          .fromSearchParams(new URL(req.url, "http://localhost").searchParams)
          .pipe(
            Effect.mapError(
              (err) => new ValidationError({ message: err.message }),
            ),
          );
        return yield* runAuthed(operation, yield* listInput(operation, { ...base, ...parsed }));
      })
    : parseListQueryFromRequest.pipe(
        Effect.flatMap((query) => listInput(operation, { ...base, ...query })),
        Effect.flatMap((input) => runAuthed(operation, input)),
      );

// Pre-build the Effect HttpApi router and Web handler ONCE at module scope.
const AuthenticationLive = Layer.succeed(Authentication, (httpEffect) =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const app = yield* RequestApp;
    if (!app) {
      return yield* new AuthenticationError({
        message: "Please sign in to continue.",
      });
    }
    const actor = yield* app
      .authenticate(new Headers(req.headers))
      .pipe(
        Effect.mapError(
          () =>
            new AuthenticationError({
              message: "Please sign in to continue.",
            }),
        ),
      );
    if (!actor) {
      return yield* new AuthenticationError({
        message: "Please sign in to continue.",
      });
    }
    return yield* httpEffect.pipe(Effect.provideService(Principal, actor));
  }),
);

const nativeHandlers = HttpApiBuilder.group(EdgeApi, "native", (handlers) =>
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
      runAuthedList(operationsById.nativeDeliveries, { ...req.params }),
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
      runAuthedList(operationsById.listNativeJobs, { ...req.params }),
    )
    .handle("cancelNativeJob", (req) =>
      runAuthed(operationsById.cancelNativeJob, { ...req.params }),
    ),
);

const authHandlers = HttpApiBuilder.group(EdgeApi, "auth", (handlers) =>
  handlers
    .handle("getCapabilities", (req) =>
      runAuthed(operationsById.getCapabilities, { ...req.query }),
    )
    .handle("identity", () => runAuthed(operationsById.identity, {})),
);

const healthHandlers = HttpApiBuilder.group(EdgeApi, "health", (handlers) =>
  handlers.handle("health", () => runPublic(operationsById.health, {})),
);

const organizationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "organizations",
  (handlers) =>
    handlers
      .handle("listOrganizations", () =>
        runAuthedList(operationsById.listOrganizations, {}),
      )
      .handle("createOrganization", (req) =>
        runAuthed(operationsById.createOrganization, { ...req.payload }),
      )
      .handle("bootstrapOrganization", (req) =>
        runAuthed(operationsById.bootstrapOrganization, { ...req.params }),
      )
      .handle("updateOrganization", (req) =>
        runAuthed(operationsById.updateOrganization, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("deleteOrganization", (req) =>
        runAuthed(operationsById.deleteOrganization, { ...req.params }),
      )
      .handle("transferOwnership", (req) =>
        runAuthed(operationsById.transferOwnership, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("listNotifications", (req) =>
        runAuthedList(operationsById.listNotifications, { ...req.params }),
      )
      .handle("listAuditLog", (req) =>
        runAuthedList(operationsById.listAuditLog, { ...req.params }),
      ),
);

const workspaceHandlers = HttpApiBuilder.group(
  EdgeApi,
  "workspace",
  (handlers) =>
    handlers
      .handle("listWorkspaces", (req) =>
        runAuthed(operationsById.listWorkspaces, { ...req.params }),
      )
      .handle("createWorkspace", (req) =>
        runAuthed(operationsById.createWorkspace, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("listWorkspaceMembers", (req) =>
        runAuthed(operationsById.listWorkspaceMembers, { ...req.params }),
      )
      .handle("getWorkspace", (req) =>
        runAuthed(operationsById.getWorkspace, { ...req.params }),
      )
      .handle("updateWorkspace", (req) =>
        runAuthed(operationsById.updateWorkspace, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("deleteWorkspace", (req) =>
        runAuthed(operationsById.deleteWorkspace, { ...req.params }),
      )
      .handle("assignWorkspaceMember", (req) =>
        runAuthed(operationsById.assignWorkspaceMember, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("unassignWorkspaceMember", (req) =>
        runAuthed(operationsById.unassignWorkspaceMember, { ...req.params }),
      ),
);

const membersHandlers = HttpApiBuilder.group(EdgeApi, "members", (handlers) =>
  handlers
    .handle("listMembers", (req) =>
      runAuthedList(operationsById.listMembers, { ...req.params }),
    )
    .handle("updateMember", (req) =>
      runAuthed(operationsById.updateMember, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("removeMember", (req) =>
      runAuthed(operationsById.removeMember, { ...req.params }),
    )
    .handle("createInvitation", (req) =>
      runAuthed(operationsById.createInvitation, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

const invitesHandlers = HttpApiBuilder.group(EdgeApi, "invites", (handlers) =>
  handlers
    .handle("listInvitations", (req) =>
      runAuthed(operationsById.listInvitations, { ...req.params }),
    )
    .handle("revokeInvitation", (req) =>
      runAuthed(operationsById.revokeInvitation, { ...req.params }),
    )
    .handle("acceptInvitation", (req) =>
      runAuthed(operationsById.acceptInvitation, { ...req.params }),
    ),
);

const permissionsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "permissions",
  (handlers) =>
    handlers.handle("getPermissions", (req) =>
      runAuthed(operationsById.getPermissions, { ...req.params }),
    ),
);

const creditsHandlers = HttpApiBuilder.group(EdgeApi, "credits", (handlers) =>
  handlers
    .handle("getCreditAccount", (req) =>
      runAuthed(operationsById.getCreditAccount, { ...req.params }),
    )
    .handle("getCreditLedger", (req) =>
      runAuthedList(operationsById.getCreditLedger, { ...req.params }),
    )
    .handle("getUsage", (req) =>
      runAuthedList(operationsById.getUsage, { ...req.params }),
    )
    .handle("reserveCredits", (req) =>
      runAuthed(operationsById.reserveCredits, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("commitCredits", (req) =>
      runAuthed(operationsById.commitCredits, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("releaseCredits", (req) =>
      runAuthed(operationsById.releaseCredits, { ...req.params }),
    )
    .handle("setSpendCap", (req) =>
      runAuthed(operationsById.setSpendCap, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

const featuresHandlers = HttpApiBuilder.group(
  EdgeApi,
  "features",
  (handlers) =>
    handlers
      .handle("listFeatures", (req) =>
        runAuthedList(operationsById.listFeatures, { ...req.params }),
      )
      .handle("createFeature", (req) =>
        runAuthed(operationsById.createFeature, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("voteFeature", (req) =>
        runAuthed(operationsById.voteFeature, { ...req.params }),
      )
      .handle("setFeatureStatus", (req) =>
        runAuthed(operationsById.setFeatureStatus, {
          ...req.params,
          ...req.payload,
        }),
      ),
);

const notificationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "notifications",
  (handlers) =>
    handlers.handle("readNotification", (req) =>
      runAuthed(operationsById.readNotification, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

const billingHandlers = HttpApiBuilder.group(EdgeApi, "billing", (handlers) =>
  handlers
    .handle("getSubscription", (req) =>
      runAuthed(operationsById.getSubscription, { ...req.params }),
    )
    .handle("getBillingCapabilities", (req) =>
      runAuthed(operationsById.getBillingCapabilities, { ...req.params }),
    )
    .handle("checkout", (req) =>
      runAuthed(operationsById.checkout, { ...req.params }),
    )
    .handle("portal", (req) =>
      runAuthed(operationsById.portal, { ...req.params }),
    )
    .handle("topup", (req) =>
      runAuthed(operationsById.topup, { ...req.params }),
    )
    .handle("getRecharge", (req) =>
      runAuthed(operationsById.getRecharge, { ...req.params }),
    )
    .handle("updateRecharge", (req) =>
      runAuthed(operationsById.updateRecharge, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("getStripePublicKey", (req) =>
      runAuthed(operationsById.getStripePublicKey, { ...req.params }),
    )
    .handle("billingHistory", (req) =>
      runAuthed(operationsById.billingHistory, { ...req.params }),
    ),
);

const jobsHandlers = HttpApiBuilder.group(EdgeApi, "jobs", (handlers) =>
  handlers
    .handle("drainJobs", (req) =>
      runAuthed(operationsById.drainJobs, { ...req.params }),
    )
    .handle("listJobs", (req) =>
      runAuthed(operationsById.listJobs, { ...req.params }),
    ),
);

const feedbackPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "feedbackPublic",
  (handlers) =>
    handlers
      .handle("listFeedback", () =>
        runPublicList(operationsById.listFeedback, {}),
      )
      .handle("listFeedbackComments", (req) =>
        runPublic(operationsById.listFeedbackComments, { ...req.params }),
      )
      .handle("getEmailFeedbackSession", (req) =>
        runPublic(operationsById.getEmailFeedbackSession, { ...req.query }),
      )
      .handle("submitEmailFeedback", (req) =>
        runPublic(operationsById.submitEmailFeedback, { ...req.payload }),
      ),
);

const feedbackHandlers = HttpApiBuilder.group(
  EdgeApi,
  "feedback",
  (handlers) =>
    handlers
      .handle("getFeedbackAccess", () =>
        runAuthed(operationsById.getFeedbackAccess, {}),
      )
      .handle("createFeedback", (req) =>
        runAuthed(operationsById.createFeedback, { ...req.payload }),
      )
      .handle("voteFeedback", (req) =>
        runAuthed(operationsById.voteFeedback, { ...req.params }),
      )
      .handle("unvoteFeedback", (req) =>
        runAuthed(operationsById.unvoteFeedback, { ...req.params }),
      )
      .handle("feedbackStatus", (req) =>
        runAuthed(operationsById.feedbackStatus, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("commentFeedback", (req) =>
        runAuthed(operationsById.commentFeedback, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("submitFeedbackReport", (req) =>
        runAuthed(operationsById.submitFeedbackReport, { ...req.payload }),
      )
      .handle("upsertFeedbackRating", (req) =>
        runAuthed(operationsById.upsertFeedbackRating, { ...req.payload }),
      ),
);

const emailHandlers = HttpApiBuilder.group(EdgeApi, "email", (handlers) =>
  handlers
    .handle("getEmailDeliveryStatus", (req) =>
      runAuthed(operationsById.getEmailDeliveryStatus, { ...req.params }),
    )
    .handle("emailPreviews", (req) =>
      runAuthedList(operationsById.emailPreviews, { ...req.params }),
    )
    .handle("emailPreferences", (req) =>
      runAuthed(operationsById.emailPreferences, { ...req.params }),
    )
    .handle("setEmailPreferences", (req) =>
      runAuthed(operationsById.setEmailPreferences, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

const emailPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "emailPublic",
  (handlers) =>
    handlers.handle("unsubscribe", (req) =>
      runPublic(operationsById.unsubscribe, { ...req.params }),
    ),
);

const keysHandlers = HttpApiBuilder.group(EdgeApi, "keys", (handlers) =>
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

const modulesPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "modulesPublic",
  (handlers) =>
    handlers.handle("getModules", () =>
      runPublic(operationsById.getModules, {}),
    ),
);

const adminHandlers = HttpApiBuilder.group(EdgeApi, "admin", (handlers) =>
  handlers
    .handle("adminOrganizations", () =>
      runAuthed(operationsById.adminOrganizations, {}),
    )
    .handle("getAdminFeedbackSummary", (req) =>
      runAuthed(operationsById.getAdminFeedbackSummary, { ...req.query }),
    )
    .handle("listAdminFeedbackItems", (req) =>
      runAuthed(operationsById.listAdminFeedbackItems, { ...req.query }),
    )
    .handle("getAdminFeedbackRankings", (req) =>
      runAuthed(operationsById.getAdminFeedbackRankings, { ...req.query }),
    )
    .handle("updateAdminFeedbackTriage", (req) =>
      runAuthed(operationsById.updateAdminFeedbackTriage, {
        ...req.params,
        ...req.payload,
      }),
    ),
);

const campaignsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "campaigns",
  (handlers) =>
    handlers
      .handle("listCampaigns", (req) =>
        runAuthedList(operationsById.listCampaigns, { ...req.params }),
      )
      .handle("createCampaign", (req) =>
        runAuthed(operationsById.createCampaign, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("enrollCampaign", (req) =>
        runAuthed(operationsById.enrollCampaign, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("cancelCampaign", (req) =>
        runAuthed(operationsById.cancelCampaign, { ...req.params }),
      ),
);

const automationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "automations",
  (handlers) =>
    handlers
      .handle("listAutomations", (req) =>
        runAuthedList(operationsById.listAutomations, { ...req.params }),
      )
      .handle("createAutomation", (req) =>
        runAuthed(operationsById.createAutomation, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("pauseAutomation", (req) =>
        runAuthed(operationsById.pauseAutomation, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("automationHistory", (req) =>
        runAuthedList(operationsById.automationHistory, { ...req.params }),
      ),
);

// scaffold:api-handlers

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
  adminHandlers,
  campaignsHandlers,
  automationsHandlers,
  // scaffold:all-handlers
);

const ApiLayer = HttpApiBuilder.layer(EdgeApi).pipe(
  Layer.provide(AllHandlers),
  Layer.provide(AuthenticationLive),
  Layer.provide(PlatformLayer),
  Layer.provideMerge(SyncScheduler),
);

const apiWebHandler = HttpRouter.toWebHandler(ApiLayer, {
  disableLogger: true,
});

const SPA_ROUTE_RE =
  /^\/(dashboard|onboarding|features|feedback|feedback-admin|roadmap|credits|billing|notifications|email|campaigns|automations|native-jobs|audit|data|settings|oauth|org|app|account|admin|sign-in|sign-up|forgot-password|reset-password|invite|device|authorize|unsubscribe)(\/|$)/;

const STATIC_ASSET_EXT_RE =
  /\.(html|js|mjs|css|json|png|jpe?g|webp|gif|svg|ico|woff2?|xml|txt)$/i;

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const COMPACT_MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
const INVALID_HOST_CHARS = /[\s/\\@?#]/;

function isInvalidHostHeader(host: string): boolean {
  if (host.length === 0 || INVALID_HOST_CHARS.test(host)) return true;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function maxBodyBytesForPath(pathname: string): number {
  if (
    pathname === "/api/billing/webhook" ||
    pathname.startsWith("/api/internal/native/") ||
    pathname.startsWith("/v1/private/feedback/") ||
    pathname === "/v1/email/feedback" ||
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/")
  ) {
    return COMPACT_MAX_BODY_BYTES;
  }
  return DEFAULT_MAX_BODY_BYTES;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const PUBLIC_PAGE_PATHS = new Set([
  "/",
  "/blog",
  "/blog/a-small-start",
  "/feedback",
  "/roadmap",
  "/pricing",
  "/changelog",
  "/terms",
  "/privacy",
]);

const ALLOWED_AUTH_ORG_PATHS = new Set([
  "/api/auth/organization/create",
  "/api/auth/organization/set-active",
  "/api/auth/organization/set-active-team",
]);

function contentTypeFor(filePath: string): string {
  return (
    CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream"
  );
}

async function readSafeFile(
  assetsDir: string,
  relativePath: string,
  headOnly: boolean,
): Promise<{
  readonly bytes: Buffer<ArrayBuffer> | null;
  readonly size: number;
  readonly filePath: string;
} | null> {
  const candidate = resolve(assetsDir, relativePath);
  if (candidate !== assetsDir && !candidate.startsWith(assetsDir + sep)) {
    return null;
  }
  try {
    const info = await stat(candidate);
    if (!info.isFile()) return null;
    const [realRoot, realCandidate] = await Promise.all([
      realpath(assetsDir),
      realpath(candidate),
    ]);
    if (!realCandidate.startsWith(realRoot + sep)) return null;
    if (headOnly) {
      return { bytes: null, size: info.size, filePath: realCandidate };
    }
    const data = await readFile(realCandidate);
    return { bytes: data, size: data.byteLength, filePath: realCandidate };
  } catch {
    return null;
  }
}

async function serveStaticOrSpa(
  request: Request,
  url: URL,
  env: Pick<AppEnv, "ASSETS_DIR">,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD", "content-type": "text/plain" },
    });
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad Request", {
      status: 400,
      headers: { "content-type": "text/plain" },
    });
  }

  if (
    decodedPath.includes("\0") ||
    decodedPath.includes("\\") ||
    decodedPath.split("/").includes("..")
  ) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "content-type": "text/plain" },
    });
  }

  const assetsDir = resolve(env.ASSETS_DIR ?? resolve("apps/web/dist"));
  const isAppRoute = SPA_ROUTE_RE.test(decodedPath);
  const isAsset = STATIC_ASSET_EXT_RE.test(decodedPath);
  const trimmedPath = decodedPath.length > 1 ? decodedPath.replace(/\/$/, "") : decodedPath;
  const isPublicPage =
    PUBLIC_PAGE_PATHS.has(trimmedPath) || PUBLIC_PAGE_PATHS.has(decodedPath);

  if (!isAppRoute && !isAsset && !isPublicPage) {
    return new Response("Page not found", {
      status: 404,
      headers: {
        "content-type": "text/plain",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const headOnly = request.method === "HEAD";

  if (isAsset) {
    const rel = decodedPath.replace(/^\/+/, "");
    const file = await readSafeFile(assetsDir, rel, headOnly);
    if (file) {
      const isHtml = extname(file.filePath).toLowerCase() === ".html";
      const headers = new Headers({
        "content-type": contentTypeFor(file.filePath),
        "content-length": String(file.size),
        "cache-control": decodedPath.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "public, max-age=300",
        "x-content-type-options": "nosniff",
      });
      if (isHtml) {
        headers.set("referrer-policy", "strict-origin-when-cross-origin");
        headers.set("x-frame-options", "DENY");
      }
      return new Response(headOnly ? null : file.bytes, {
        status: 200,
        headers,
      });
    }
    if (!isAppRoute) {
      return new Response("Page not found", {
        status: 404,
        headers: {
          "content-type": "text/plain",
          "x-content-type-options": "nosniff",
        },
      });
    }
  }

  // Serve pre-rendered public page if present, otherwise SPA index.html fallback.
  let file: {
    readonly bytes: Buffer<ArrayBuffer> | null;
    readonly size: number;
    readonly filePath: string;
  } | null = null;
  if (isPublicPage && trimmedPath !== "/") {
    const pageRel = trimmedPath.replace(/^\/+/, "");
    file = await readSafeFile(assetsDir, `${pageRel}/index.html`, headOnly);
  }
  if (!file) {
    file = await readSafeFile(assetsDir, "index.html", headOnly);
  }
  if (!file) {
    return new Response("Frontend assets not built", {
      status: 404,
      headers: {
        "content-type": "text/plain",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-length": String(file.size),
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
  });
  if (isAppRoute && !isPublicPage) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return new Response(headOnly ? null : file.bytes, {
    status: 200,
    headers,
  });
}

function handleHealth(
  request: Request,
  env: Pick<AppEnv, "RELEASE_COMMIT">,
): Response | undefined {
  const url = new URL(request.url);
  if (
    url.pathname === "/health" &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    const payload = JSON.stringify({
      status: "ok",
      commit: env.RELEASE_COMMIT ?? "dev",
      provider: "postgres",
      runtime: "node",
    });
    return new Response(request.method === "HEAD" ? null : payload, {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload, "utf8")),
      },
    });
  }
  return undefined;
}

function localIdentity(
  response: Response,
  env: Pick<AppEnv, "ENVIRONMENT" | "WORKTREE_ID">,
): Response {
  if (env.ENVIRONMENT !== "local" || !env.WORKTREE_ID) return response;
  const headers = new Headers(response.headers);
  headers.set("x-tx-worktree", env.WORKTREE_ID);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export interface ApiRequestMeta {
  readonly remoteAddress?: string | undefined;
  readonly fromMcp?: boolean | undefined;
  readonly resolvedClientIp?: string | undefined;
}

const mcpCallerContext = new AsyncLocalStorage<{
  readonly remoteAddress?: string | undefined;
  readonly resolvedClientIp: string;
}>();

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

function clientIpKey(request: Request, remoteAddress?: string): string {
  if (process.env.TRUST_PROXY === "true") {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const rightmost = hops.at(-1);
      if (rightmost) return normalizeIp(rightmost);
    }
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) return normalizeIp(realIp);
  }
  if (remoteAddress && remoteAddress.trim().length > 0) {
    return normalizeIp(remoteAddress);
  }
  return "local";
}

async function routeRequest(
  request: Request,
  env: ApiEnv,
  mcpHandler: (request: Request) => Promise<Response>,
  meta?: ApiRequestMeta,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/billing/webhook" && request.method === "POST") {
    return handleStripeWebhook(request, env);
  }
  if (url.pathname.startsWith("/api/internal/native/")) {
    return nativeBridge(request, env);
  }
  if (url.pathname.startsWith("/v1/private/feedback/")) {
    return handlePrivateFeedback(request, env);
  }
  if (url.pathname === "/journal" || url.pathname.startsWith("/journal/")) {
    const location = url.pathname.replace(/^\/journal/, "/blog") + url.search;
    return new Response(null, {
      status: 308,
      headers: { location },
    });
  }
  if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
    const callerKey =
      meta?.resolvedClientIp ?? clientIpKey(request, meta?.remoteAddress);
    if (
      env.RATE_LIMITER &&
      request.method !== "GET" &&
      request.method !== "HEAD"
    ) {
      const { success } = await env.RATE_LIMITER.limit({
        key: callerKey,
      });
      if (!success) {
        return Response.json({ error: "Too many requests" }, { status: 429 });
      }
    }
    return mcpCallerContext.run(
      { remoteAddress: meta?.remoteAddress, resolvedClientIp: callerKey },
      () => mcpHandler(request),
    );
  }
  if (
    !url.pathname.startsWith("/api/") &&
    !url.pathname.startsWith("/.well-known/") &&
    url.pathname !== "/v1/email/feedback"
  ) {
    return serveStaticOrSpa(request, url, env);
  }
  if (
    env.RATE_LIMITER &&
    !meta?.fromMcp &&
    request.method !== "GET" &&
    request.method !== "HEAD"
  ) {
    const { success } = await env.RATE_LIMITER.limit({
      key:
        meta?.resolvedClientIp ?? clientIpKey(request, meta?.remoteAddress),
    });
    if (!success) {
      return Response.json({ error: "Too many requests" }, { status: 429 });
    }
  }
  if (!env.AUTH_SECRET) {
    return Response.json(
      { error: "Authentication unavailable" },
      { status: 503 },
    );
  }

  if (
    url.pathname === "/.well-known/oauth-protected-resource" ||
    url.pathname === "/.well-known/oauth-protected-resource/mcp"
  ) {
    return Response.json({
      resource: env.APP_URL + "/mcp",
      authorization_servers: [env.APP_URL + "/api/auth"],
      scopes_supported: [
        "api:read",
        "api:write",
        ...operations
          .filter((operation) => !operation.protocol)
          .map((operation) => `op:${operation.id}`),
      ],
    });
  }

  // Construct the application context ONCE per request and share across auth + HttpApi.
  const trace = traceCarrier(request.headers);
  const app = createApplication(env, trace ? { trace } : {});

  if (
    url.pathname === "/.well-known/oauth-authorization-server" ||
    url.pathname === "/.well-known/oauth-authorization-server/api/auth"
  ) {
    return oauthProviderAuthServerMetadata(app.auth)(request);
  }
  if (url.pathname === "/.well-known/openid-configuration") {
    return oauthProviderOpenIdConfigMetadata(app.auth)(request);
  }
  if (url.pathname.startsWith("/api/auth/api-key/")) {
    return Response.json(
      {
        code: "forbidden",
        message: "Manage scoped API keys through organization settings.",
      },
      { status: 403 },
    );
  }
  if (
    url.pathname.startsWith("/api/auth/organization/") &&
    !ALLOWED_AUTH_ORG_PATHS.has(url.pathname)
  ) {
    return Response.json(
      {
        code: "forbidden",
        message:
          "Use the organization application API for management operations.",
      },
      { status: 403 },
    );
  }
  if (url.pathname.startsWith("/api/auth/")) {
    return app.auth.handler(request);
  }

  const requestContext = Context.make(RequestApp, app);
  return apiWebHandler.handler(request, requestContext);
}

async function readBoundedWebRequest(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly response: Response }
> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request };
  }
  const rawLength = request.headers.get("content-length")?.trim();
  if (rawLength !== undefined) {
    if (!/^\d+$/.test(rawLength)) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Invalid Content-Length header" },
          { status: 400 },
        ),
      };
    }
    if (Number(rawLength) > maxBytes) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Payload Too Large" },
          { status: 413 },
        ),
      };
    }
  }
  if (request.body === null) {
    return { ok: true, request };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let streamDone = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        return {
          ok: false,
          response: Response.json(
            { error: "Payload Too Large" },
            { status: 413 },
          ),
        };
      }
      chunks.push(value);
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    request: new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(totalBytes > 0 ? { body } : {}),
    }),
  };
}

export interface ApiFetchHandlerOptions {
  readonly createMcpHandler?: typeof createMcpFetchHandler;
}

/** Pure Web-standard fetch handler for the Node.js API server. */
export function createApiFetchHandler(
  env: ApiEnv,
  options?: ApiFetchHandlerOptions,
): (request: Request, meta?: ApiRequestMeta) => Promise<Response> {
  const handleApi = async (
    request: Request,
    meta?: ApiRequestMeta,
  ): Promise<Response> => {
    const health = handleHealth(request, env);
    if (health) return localIdentity(health, env);
    const url = new URL(request.url);
    const bounded = await readBoundedWebRequest(
      request,
      maxBodyBytesForPath(url.pathname),
    );
    if (!bounded.ok) {
      return localIdentity(bounded.response, env);
    }
    const response = await observeHttp(bounded.request, env, (tracedRequest) =>
      routeRequest(tracedRequest, env, mcpHandler, meta),
    );
    return localIdentity(response, env);
  };

  const mcpHandler = (options?.createMcpHandler ?? createMcpFetchHandler)({
    APP_URL: env.APP_URL,
    fetch: (req) => {
      const caller = mcpCallerContext.getStore();
      return handleApi(req, {
        remoteAddress: caller?.remoteAddress,
        resolvedClientIp: caller?.resolvedClientIp,
        fromMcp: true,
      });
    },
  });

  return handleApi;
}

type NodeRequestConversion =
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

export function resolveRequestProtocol(
  req: Pick<IncomingMessage, "headers">,
  appUrl: string,
): "http:" | "https:" {
  if (process.env.TRUST_PROXY === "true") {
    const rawProto = req.headers["x-forwarded-proto"];
    const joined = Array.isArray(rawProto) ? rawProto.join(",") : rawProto;
    const rightmostProto = joined
      ?.split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0)
      .at(-1);
    if (rightmostProto === "https") return "https:";
    if (rightmostProto === "http") return "http:";
  }
  try {
    const protocol = new URL(appUrl).protocol;
    if (protocol === "https:" || protocol === "http:") {
      return protocol;
    }
  } catch {
    /* ignore malformed APP_URL and fall back to http: */
  }
  return "http:";
}

function readBoundedNodeBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  return new Promise((resolveBody) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result:
        | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
        | {
            readonly ok: false;
            readonly status: 400 | 413;
            readonly error: string;
          },
    ) => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
      resolveBody(result);
    };

    const onData = (chunk: Buffer | string) => {
      const bytes =
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({ ok: false, status: 413, error: "Payload Too Large" });
        return;
      }
      chunks.push(bytes);
    };

    const onEnd = () => {
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      finish({ ok: true, bytes: combined });
    };

    const onError = () => {
      finish({ ok: false, status: 400, error: "Request body error" });
    };

    const onClose = () => {
      if (!req.complete) {
        finish({ ok: false, status: 400, error: "Request body aborted" });
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

async function nodeRequestToWebRequest(
  req: IncomingMessage,
  fallbackOrigin: string,
  appUrl: string,
): Promise<NodeRequestConversion> {
  const rawUrl = req.url ?? "/";
  if (
    !rawUrl.startsWith("/") ||
    rawUrl.startsWith("//") ||
    rawUrl.startsWith("/\\")
  ) {
    return { ok: false, status: 400, error: "Invalid request target" };
  }

  const rawHost = req.headers.host;
  if (rawHost !== undefined && isInvalidHostHeader(rawHost)) {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  const protocol = resolveRequestProtocol(req, appUrl);
  let url: URL;
  try {
    const origin =
      rawHost !== undefined ? `${protocol}//${rawHost}` : fallbackOrigin;
    const expectedOrigin = new URL(origin).origin;
    url = new URL(rawUrl, origin);
    if (url.origin !== expectedOrigin) {
      return { ok: false, status: 400, error: "Invalid request target" };
    }
  } catch {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      headers.set(key, value.join(key.toLowerCase() === "cookie" ? "; " : ", "));
    } else {
      headers.set(key, value);
    }
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request: new Request(url, { method, headers }) };
  }

  const maxBodyBytes = maxBodyBytesForPath(url.pathname);
  const rawLength = req.headers["content-length"];
  const lengthHeader = Arr.isArray(rawLength) ? rawLength[0] : rawLength;
  if (lengthHeader !== undefined) {
    const trimmed = lengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, status: 400, error: "Invalid Content-Length header" };
    }
    if (Number(trimmed) > maxBodyBytes) {
      return { ok: false, status: 413, error: "Payload Too Large" };
    }
  }

  const bodyResult = await readBoundedNodeBody(req, maxBodyBytes);
  if (!bodyResult.ok) {
    return bodyResult;
  }

  return {
    ok: true,
    request: new Request(url, {
      method,
      headers,
      ...(bodyResult.bytes.byteLength > 0 ? { body: bodyResult.bytes } : {}),
    }),
  };
}

export interface NodeWritableResponse {
  statusCode: number;
  statusMessage: string;
  readonly headersSent?: boolean;
  readonly destroyed: boolean;
  readonly writableEnded: boolean;
  setHeader: (name: string, value: string | readonly string[]) => void;
  write: (chunk: Uint8Array) => boolean;
  end: () => void;
  once: (event: string, listener: () => void) => void;
  off: (event: string, listener: () => void) => void;
}

function waitForDrainOrClose(res: NodeWritableResponse): Promise<boolean> {
  if (res.destroyed || res.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolveWait) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onStop);
      res.off("error", onStop);
    };
    const onDrain = () => {
      cleanup();
      resolveWait(true);
    };
    const onStop = () => {
      cleanup();
      resolveWait(false);
    };
    res.once("drain", onDrain);
    res.once("close", onStop);
    res.once("error", onStop);
  });
}

export async function writeWebResponseToNode(
  response: Response,
  res: NodeWritableResponse,
  method: string,
): Promise<void> {
  if (res.headersSent || res.destroyed || res.writableEnded) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  res.statusCode = response.status;
  if (response.statusText) {
    res.statusMessage = response.statusText;
  }
  const setCookies = response.headers.getSetCookie();
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    res.setHeader(key, value);
  }
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  if (method === "HEAD" || response.body === null) {
    if (response.body !== null) {
      await response.body.cancel().catch(() => {});
    }
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
    return;
  }
  const reader = response.body.getReader();
  let streamDone = false;
  try {
    while (true) {
      if (res.destroyed || res.writableEnded) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (res.destroyed || res.writableEnded) {
        break;
      }
      if (value && value.byteLength > 0 && !res.write(value)) {
        const canContinue = await waitForDrainOrClose(res);
        if (!canContinue) {
          break;
        }
      }
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

export interface ApiServerHandle {
  readonly server: Server;
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

function shutdownTimeoutMs(): number {
  const raw = Number(
    process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

/** Start the Node.js HTTP API server. Pass `port: 0` for an ephemeral port in tests. */
export async function startApiServer(
  env: ApiEnv,
  options?: { readonly port?: number; readonly host?: string },
): Promise<ApiServerHandle> {
  const host = options?.host ?? env.HOST ?? "127.0.0.1";
  const requestedPort = options?.port ?? env.PORT ?? 4000;
  let boundOrigin = `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${requestedPort}`;
  const handler = createApiFetchHandler(env);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const converted = await nodeRequestToWebRequest(
          req,
          boundOrigin,
          env.APP_URL,
        );
        if (!converted.ok) {
          if (converted.status === 413) {
            req.pause();
          }
          if (!res.headersSent) {
            res.writeHead(converted.status, {
              "content-type": "application/json",
              ...(converted.status === 413 ? { connection: "close" } : {}),
            });
          }
          if (!res.writableEnded && !res.destroyed) {
            res.end(JSON.stringify({ error: converted.error }), () => {
              if (converted.status === 413) {
                req.socket?.end();
                const timer = setTimeout(() => {
                  req.destroy();
                }, 50);
                timer.unref?.();
              }
            });
          } else if (converted.status === 413) {
            req.destroy();
          }
          return;
        }
        const webResponse = await handler(converted.request, {
          remoteAddress: req.socket.remoteAddress,
        });
        await writeWebResponseToNode(
          webResponse,
          res,
          (req.method ?? "GET").toUpperCase(),
        );
      } catch (error) {
        console.error("Unhandled HTTP server error", error);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end(
            JSON.stringify({
              code: "unavailable",
              message: "The service is temporarily unavailable.",
            }),
          );
        }
      }
    })();
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 65_000;

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : requestedPort;
  const connectHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  boundOrigin = `http://${connectHost}:${port}`;

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    const timeoutMs = shutdownTimeoutMs();
    closePromise = new Promise<void>((resolveClose, rejectClose) => {
      const forceTimer = setTimeout(() => {
        server.closeAllConnections?.();
      }, timeoutMs);
      forceTimer.unref?.();
      server.close((error) => {
        clearTimeout(forceTimer);
        if (error) rejectClose(error);
        else resolveClose();
      });
      server.closeIdleConnections?.();
    });
    return closePromise;
  };

  return {
    server,
    port,
    host,
    url: boundOrigin,
    close,
  };
}

export function readProcessDatabaseUrls(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): {
  readonly CONTROL_DB: string;
  readonly SHARD_0: string;
  readonly SHARD_1: string;
} {
  const control =
    envSource.POSTGRES_CONTROL_DB_URL?.trim() ||
    envSource.CONTROL_DATABASE_URL?.trim();
  const shard0 =
    envSource.POSTGRES_SHARD_0_URL?.trim() ||
    envSource.SHARD_0_DATABASE_URL?.trim();
  const shard1 =
    envSource.POSTGRES_SHARD_1_URL?.trim() ||
    envSource.SHARD_1_DATABASE_URL?.trim();
  if (!control || !shard0 || !shard1) {
    throw new Error(
      "Database URLs are required. Set POSTGRES_CONTROL_DB_URL, POSTGRES_SHARD_0_URL, and POSTGRES_SHARD_1_URL (or legacy CONTROL_DATABASE_URL, SHARD_0_DATABASE_URL, SHARD_1_DATABASE_URL). Control and tenant planes require separate Postgres URLs.",
    );
  }
  return { CONTROL_DB: control, SHARD_0: shard0, SHARD_1: shard1 };
}

export function resolveApiListenConfig(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): { readonly port: number; readonly host: string } {
  const rawPort = envSource.PORT ?? envSource.API_PORT ?? "4000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid API port: ${rawPort}`);
  }
  const host = envSource.HOST ?? envSource.API_HOST ?? "0.0.0.0";
  return { port, host };
}

export function readProcessOverrides(
  port: number,
  host: string,
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): NodeAppEnvOverrides {
  const rawEnvironment = envSource.ENVIRONMENT;
  if (
    rawEnvironment !== undefined &&
    rawEnvironment !== "" &&
    rawEnvironment !== "local" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      `Unrecognized ENVIRONMENT "${rawEnvironment}". Expected "local", "staging", or "prod".`,
    );
  }
  if (
    envSource.NODE_ENV === "production" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      'When NODE_ENV=production, ENVIRONMENT must be explicitly set to "staging" or "prod".',
    );
  }
  const environment: "local" | "staging" | "prod" =
    rawEnvironment === "staging" || rawEnvironment === "prod"
      ? rawEnvironment
      : "local";

  const rawAuthSecret = envSource.AUTH_SECRET;
  if (
    environment !== "local" &&
    (!rawAuthSecret || rawAuthSecret.length < 32)
  ) {
    throw new Error(
      `AUTH_SECRET of at least 32 characters is required when ENVIRONMENT="${environment}".`,
    );
  }

  return {
    PORT: port,
    HOST: host,
    ENVIRONMENT: environment,
    APP_URL: envSource.APP_URL ?? `http://127.0.0.1:${port}`,
    AUTH_SECRET:
      rawAuthSecret ??
      "local-dev-secret-change-in-production-32chars",
    DEFAULT_SHARD: envSource.DEFAULT_SHARD ?? "shard-0",
    ASSETS_DIR: envSource.ASSETS_DIR,
    RELEASE_COMMIT: envSource.RELEASE_COMMIT,
    WORKTREE_ID: envSource.WORKTREE_ID,
    ENABLED_MODULES: envSource.ENABLED_MODULES,
    POSTHOG_API_KEY: envSource.POSTHOG_API_KEY,
    POSTHOG_HOST: envSource.POSTHOG_HOST,
    SENTRY_DSN: envSource.SENTRY_DSN,
    SENTRY_SPOTLIGHT: envSource.SENTRY_SPOTLIGHT,
    SYSTEM_ADMIN_EMAILS: envSource.SYSTEM_ADMIN_EMAILS,
    LOCAL_EXTERNAL_EFFECTS: envSource.LOCAL_EXTERNAL_EFFECTS,
    TEMPORAL_ENABLED: envSource.TEMPORAL_ENABLED,
    NATIVE_TRANSPORT: envSource.NATIVE_TRANSPORT,
    NATIVE_DISPATCHER_URL: envSource.NATIVE_DISPATCHER_URL,
    NATIVE_BRIDGE_SECRET: envSource.NATIVE_BRIDGE_SECRET,
    STRIPE_PUBLISHABLE_KEY: envSource.STRIPE_PUBLISHABLE_KEY,
    STRIPE_SECRET_KEY: envSource.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: envSource.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_ID: envSource.STRIPE_PRICE_ID,
    STRIPE_TOPUP_PRICE_ID: envSource.STRIPE_TOPUP_PRICE_ID,
    STRIPE_TOPUP_CREDITS: envSource.STRIPE_TOPUP_CREDITS,
    RESEND_API_KEY: envSource.RESEND_API_KEY,
    EMAIL_FROM: envSource.EMAIL_FROM,
    GOOGLE_CLIENT_ID: envSource.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: envSource.GOOGLE_CLIENT_SECRET,
    FEEDBACK_API_TOKEN: envSource.FEEDBACK_API_TOKEN,
    FEEDBACK_APP_ID: envSource.FEEDBACK_APP_ID,
    OTEL_EXPORTER_OTLP_ENDPOINT: envSource.OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_ACCESS_CLIENT_ID: envSource.OTEL_ACCESS_CLIENT_ID,
    OTEL_ACCESS_CLIENT_SECRET: envSource.OTEL_ACCESS_CLIENT_SECRET,
    OTEL_ALLOW_INSECURE_INTERNAL: envSource.OTEL_ALLOW_INSECURE_INTERNAL,
    OTEL_SERVICE_NAME: envSource.OTEL_SERVICE_NAME,
    OTEL_SERVICE_VERSION: envSource.OTEL_SERVICE_VERSION,
  };
}

async function runCli(): Promise<void> {
  const { port, host } = resolveApiListenConfig();
  const opened = openNodeAppEnv({
    urls: readProcessDatabaseUrls(),
    overrides: readProcessOverrides(port, host),
  });

  const handle = await startApiServer(opened.env, { port, host });
  console.info(
    `API server listening on ${handle.url} (host=${handle.host}, port=${handle.port}, env=${opened.env.ENVIRONMENT})`,
  );

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.info(`Received ${signal}; shutting down API server...`);
    try {
      await handle.close();
    } finally {
      await opened.dispose();
    }
    process.exit(0);
  };

  const onSignal = (signal: string) => {
    void shutdown(signal).catch((error) => {
      console.error(`Error shutting down API server on ${signal}`, error);
      process.exit(1);
    });
  };

  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  void runCli().catch((error) => {
    console.error("Failed to start API server", error);
    process.exit(1);
  });
}
