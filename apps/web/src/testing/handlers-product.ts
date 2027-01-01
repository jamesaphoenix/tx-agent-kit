import {
  SubmitEmailFeedbackInput,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
} from "@tx-agent-kit/application/api";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Schema } from "effect";
import {
  matchMockRoutes,
  type AppTestRequest,
  type MockHandlerContext,
  type MockRoute,
} from "./app-client-state";
import { jsonResponse, pageResponse, parseBody } from "./responses";

const FEATURES_AND_FEEDBACK_ROUTES: ReadonlyArray<MockRoute> = [
  {
    method: "GET",
    path: /^\/api\/organizations\/([^/]+)\/features$/,
    handle: (ctx, req) => pageResponse(ctx.state.features, req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/([^/]+)\/features$/,
    handle: (ctx, req, [tenantId]) => {
      const data = parseBody(
        Schema.Struct({ title: Schema.String, description: Schema.String }),
        req.body,
      );
      const created = {
        id: ctx.nextId("feat"),
        tenantId,
        title: data.title,
        description: data.description,
        status: "planned" as const,
        userId: ctx.state.identity.userId,
        createdAt: ctx.now,
      };
      ctx.state.features.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/features\/([^/]+)\/vote$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/features\/([^/]+)$/,
    handle: (ctx, req, [featId]) => {
      const data = parseBody(
        Schema.Struct({
          status: Schema.Literals(["open", "planned", "in_progress", "done"]),
        }),
        req.body,
      );
      const found = ctx.state.features.find((f) => f.id === featId);
      if (!found) return failureResponse("not_found", "Feature not found");
      found.status = data.status;
      return jsonResponse(found);
    },
  },
  {
    method: "GET",
    path: "/v1/email/feedback",
    handle: (ctx, req) => {
      const token = req.searchParams.get("token");
      if (!token || token === "invalid") {
        return failureResponse("invalid", "Invalid or expired feedback link.");
      }
      return jsonResponse(ctx.state.emailFeedbackSession);
    },
  },
  {
    method: "POST",
    path: "/v1/email/feedback",
    handle: (ctx, req) => {
      const data = parseBody(SubmitEmailFeedbackInput, req.body);
      if (!data.token || data.token === "invalid") {
        return failureResponse("invalid", "Invalid or expired feedback link.");
      }
      const details =
        data.details ?? ctx.state.emailFeedbackSession.existingDetails ?? null;
      ctx.state.emailFeedbackSubmissions.push({
        token: data.token,
        reason: data.reason,
        details,
      });
      ctx.patch({
        emailFeedbackSession: {
          ...ctx.state.emailFeedbackSession,
          existingReason: data.reason,
          existingDetails: details,
        },
      });
      return jsonResponse({
        recorded: true,
        id: ctx.nextId("ef"),
        source: ctx.state.emailFeedbackSession.source,
        reason: data.reason,
        details,
        updatedAt: ctx.iso,
      });
    },
  },
  {
    method: "POST",
    path: "/api/feedback/reports",
    handle: (ctx, req) => {
      const data = parseBody(SubmitFeedbackReportInput, req.body);
      const created = {
        id: ctx.nextId("rep"),
        category: data.category,
        message: data.message,
        route: data.route ?? null,
        viewport: data.viewport ?? null,
        posthogReplayUrl: data.posthogReplayUrl ?? null,
        actorEmail: "owner@example.test",
        actorName: "Alex Owner",
        userId: ctx.state.identity.userId,
        status: "new" as const,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      };
      ctx.state.feedbackReports.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    method: "POST",
    path: "/api/feedback/ratings",
    handle: (ctx, req) => {
      const data = parseBody(UpsertFeedbackRatingInput, req.body);
      const created = {
        id: ctx.nextId("rat"),
        surface: data.surface,
        targetKey: data.targetKey,
        userId: ctx.state.identity.userId,
        rating: data.rating,
        reasonTag: data.reasonTag ?? null,
        note: data.note ?? null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      };
      ctx.state.feedbackRatings.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    method: "GET",
    path: "/api/feedback",
    handle: (ctx, req) => pageResponse(ctx.state.feedback, req.searchParams),
  },
  {
    method: "GET",
    path: "/api/feedback/access",
    handle: (ctx) => jsonResponse(ctx.state.feedbackAccess),
  },
  {
    method: "POST",
    path: "/api/feedback",
    handle: (ctx, req) => {
      const data = parseBody(
        Schema.Struct({ title: Schema.String, description: Schema.String }),
        req.body,
      );
      const created = {
        id: ctx.nextId("fb"),
        title: data.title,
        description: data.description,
        status: "open" as const,
        userId: ctx.state.identity.userId,
        createdAt: ctx.now,
        voteCount: 0,
      };
      ctx.state.feedback.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    path: /^\/api\/feedback\/([^/]+)\/vote$/,
    handle: (ctx, req, [fbId]) => {
      const found = ctx.state.feedback.find((f) => f.id === fbId);
      if (found) {
        found.voteCount =
          req.method === "DELETE"
            ? Math.max(0, found.voteCount - 1)
            : found.voteCount + 1;
      }
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "GET",
    path: /^\/api\/feedback\/([^/]+)\/comments$/,
    handle: (ctx, req, [fbId]) =>
      pageResponse(ctx.state.feedbackComments[fbId] ?? [], req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/feedback\/([^/]+)\/comments$/,
    handle: (ctx, req, [fbId]) => {
      const data = parseBody(Schema.Struct({ body: Schema.String }), req.body);
      const created = {
        id: ctx.nextId("cmt"),
        requestId: fbId,
        userId: ctx.state.identity.userId,
        body: data.body,
        createdAt: ctx.now,
      };
      const existing = ctx.state.feedbackComments[fbId] ?? [];
      ctx.patch({
        feedbackComments: {
          ...ctx.state.feedbackComments,
          [fbId]: [...existing, created],
        },
      });
      return jsonResponse(created);
    },
  },
  {
    method: "PATCH",
    path: /^\/api\/feedback\/([^/]+)$/,
    handle: (ctx, req, [fbId]) => {
      const data = parseBody(
        Schema.Struct({
          status: Schema.Literals([
            "open",
            "planned",
            "in_progress",
            "done",
            "declined",
          ]),
        }),
        req.body,
      );
      const found = ctx.state.feedback.find((f) => f.id === fbId);
      if (found) found.status = data.status;
      return jsonResponse({ ok: true });
    },
  },
];

const MESSAGING_AND_AUTOMATIONS_ROUTES: ReadonlyArray<MockRoute> = [
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/notifications$/,
    handle: (ctx, req) =>
      pageResponse(ctx.state.notifications, req.searchParams),
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/notifications\/([^/]+)$/,
    handle: (ctx, req, [notifId]) => {
      const data = parseBody(Schema.Struct({ read: Schema.Boolean }), req.body);
      const found = ctx.state.notifications.find((n) => n.id === notifId);
      if (found) found.readAt = data.read ? ctx.now : null;
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/email\/delivery$/,
    handle: (ctx) => jsonResponse(ctx.state.emailDelivery),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/email\/previews$/,
    handle: (ctx, req) =>
      pageResponse(ctx.state.emailPreviews, req.searchParams),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/email\/preferences$/,
    handle: (ctx) => jsonResponse(ctx.state.emailPreferences),
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/email\/preferences$/,
    handle: (ctx, req) => {
      const data = parseBody(
        Schema.Struct({ subscribed: Schema.Boolean }),
        req.body,
      );
      ctx.patch({
        emailPreferences: ctx.state.emailPreferences.map((pref) => ({
          ...pref,
          unsubscribedAt: data.subscribed ? null : ctx.now,
        })),
      });
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "POST",
    path: /^\/api\/unsubscribe\/[^/]+\/[^/]+$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/([^/]+)\/campaigns$/,
    handle: (ctx, req) => pageResponse(ctx.state.campaigns, req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/([^/]+)\/campaigns$/,
    handle: (ctx, req, [tenantId]) => {
      const data = parseBody(
        Schema.Struct({
          name: Schema.String,
          trigger: Schema.String,
          steps: Schema.Array(
            Schema.Struct({
              delayMs: Schema.Number,
              subject: Schema.String,
              body: Schema.String,
            }),
          ),
        }),
        req.body,
      );
      const created = {
        id: ctx.nextId("camp"),
        tenantId,
        name: data.name,
        trigger: data.trigger,
        steps: [...data.steps],
        createdAt: ctx.now,
        cancelledAt: null,
      };
      ctx.state.campaigns.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/campaigns\/[^/]+\/(enroll|cancel)$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/([^/]+)\/automations$/,
    handle: (ctx, req) => pageResponse(ctx.state.automations, req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/([^/]+)\/automations$/,
    handle: (ctx, req, [tenantId]) => {
      const data = parseBody(
        Schema.Struct({
          name: Schema.String,
          action: Schema.String,
          intervalMs: Schema.Number,
        }),
        req.body,
      );
      const created = {
        id: ctx.nextId("auto"),
        tenantId,
        name: data.name,
        action: data.action,
        intervalMs: data.intervalMs,
        enabled: true,
        nextRunAt: ctx.now + data.intervalMs,
        createdAt: ctx.now,
      };
      ctx.state.automations.unshift(created);
      return jsonResponse(created);
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/automations\/([^/]+)\/runs$/,
    handle: (ctx, req, [autoId]) =>
      pageResponse(ctx.state.automationRuns[autoId] ?? [], req.searchParams),
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/automations\/([^/]+)$/,
    handle: (ctx, req, [autoId]) => {
      const data = parseBody(Schema.Struct({ enabled: Schema.Boolean }), req.body);
      const found = ctx.state.automations.find((a) => a.id === autoId);
      if (found) found.enabled = data.enabled;
      return jsonResponse({ ok: true });
    },
  },
];

const NATIVE_JOBS_AND_OUTBOX_ROUTES: ReadonlyArray<MockRoute> = [
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/native-jobs$/,
    handle: (ctx, req) => pageResponse(ctx.state.nativeJobs, req.searchParams),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget$/,
    handle: (ctx, _req, [jobId]) => {
      const found = ctx.state.nativeBudgets[jobId];
      return found
        ? jsonResponse(found)
        : failureResponse("not_found", "Budget not found");
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/approve$/,
    handle: (ctx, req, [jobId]) => {
      const found = ctx.state.nativeBudgets[jobId];
      if (!found) return failureResponse("not_found", "Budget not found");
      const data = parseBody(
        Schema.Struct({ requestId: Schema.String, newBudgetCredits: Schema.Number }),
        req.body,
      );
      found.budget = {
        ...found.budget,
        limitCredits: data.newBudgetCredits,
        revision: found.budget.revision + 1,
        status: "active",
      };
      found.requests = found.requests.map((r) =>
        r.id === data.requestId
          ? {
              ...r,
              status: "approved" as const,
              approvedBudgetCredits: data.newBudgetCredits,
            }
          : r,
      );
      return jsonResponse(found.budget);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/reject$/,
    handle: (ctx, req, [jobId]) => {
      const found = ctx.state.nativeBudgets[jobId];
      if (!found) return failureResponse("not_found", "Budget not found");
      const data = parseBody(Schema.Struct({ requestId: Schema.String }), req.body);
      const request = found.requests.find((r) => r.id === data.requestId);
      if (!request) {
        return failureResponse("not_found", "Budget request not found");
      }
      const rejected = { ...request, status: "rejected" as const };
      found.requests = found.requests.map((r) =>
        r.id === rejected.id ? rejected : r,
      );
      found.budget = { ...found.budget, status: "closed" };
      return jsonResponse(rejected);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/budget\/reconcile$/,
    handle: (ctx, req, [jobId]) => {
      const found = ctx.state.nativeBudgets[jobId];
      if (!found) return failureResponse("not_found", "Budget not found");
      const data = parseBody(
        Schema.Struct({ actionId: Schema.String, actualCredits: Schema.Number }),
        req.body,
      );
      found.budget = {
        ...found.budget,
        spentCredits: found.budget.spentCredits + data.actualCredits,
        status: "active",
      };
      return jsonResponse(found.budget);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)\/cancel$/,
    handle: (ctx, _req, [jobId]) => {
      const found = ctx.state.nativeJobs.find((j) => j.id === jobId);
      if (!found) return failureResponse("not_found", "Native job not found");
      found.status = "cancelled";
      return jsonResponse(found);
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/native-jobs\/([^/]+)$/,
    handle: (ctx, _req, [jobId]) => {
      const found = ctx.state.nativeJobs.find((j) => j.id === jobId);
      return found
        ? jsonResponse(found)
        : failureResponse("not_found", "Native job not found");
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/native-deliveries$/,
    handle: (ctx, req) =>
      pageResponse(ctx.state.nativeDeliveries, req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/native-deliveries\/[^/]+\/replay$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/jobs$/,
    handle: (ctx, req) => pageResponse(ctx.state.jobs, req.searchParams),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/jobs\/drain$/,
    handle: () => jsonResponse({ delivered: 0, failed: 0, emailsSent: 0 }),
  },
];

export function handleFeaturesAndFeedback(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(FEATURES_AND_FEEDBACK_ROUTES, ctx, req);
}

export function handleMessagingAndAutomations(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(MESSAGING_AND_AUTOMATIONS_ROUTES, ctx, req);
}

export function handleNativeJobsAndOutbox(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(NATIVE_JOBS_AND_OUTBOX_ROUTES, ctx, req);
}
