import { FeedbackTriageUpdateRequestSchema } from "@tx-agent-kit/application/api";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Schema } from "effect";
import {
  matchMockRoutes,
  type AppTestRequest,
  type AppTestState,
  type MockHandlerContext,
  type MockRoute,
} from "./app-client-state";
import { jsonResponse, pageResponse, parseBody } from "./responses";

function maskActorEmail(email: string | null): string | null {
  if (!email) return null;
  return `${email.charAt(0)}***@${email.split("@")[1] ?? ""}`;
}

function redactItemPii<
  T extends { readonly actorEmail: string | null; readonly actorName: string | null },
>(item: T, redact: boolean): T {
  if (!redact) return item;
  return {
    ...item,
    actorEmail: maskActorEmail(item.actorEmail),
    actorName: null,
  };
}

function matchesAdminFeedbackFilters(
  item: AppTestState["adminFeedbackItems"][number],
  params: URLSearchParams,
): boolean {
  const source = params.get("source");
  if (source && item.source !== source) return false;
  const status = params.get("status");
  if (status && item.status !== status) return false;
  const sentiment = params.get("sentiment");
  if (sentiment && item.sentiment !== sentiment) return false;
  const q = params.get("q")?.trim().toLowerCase() ?? "";
  if (q.length === 0) return true;
  const hay = `${item.summary} ${item.details ?? ""} ${item.category ?? ""} ${item.actorEmail ?? ""}`.toLowerCase();
  return hay.includes(q);
}

const SYSTEM_AND_ADMIN_ROUTES: ReadonlyArray<MockRoute> = [
  { method: "GET", path: "/api/health", handle: () => jsonResponse({ ok: true }) },
  {
    method: "GET",
    path: "/api/identity",
    handle: (ctx) => jsonResponse(ctx.state.identity),
  },
  {
    method: "GET",
    path: "/api/capabilities",
    handle: (ctx) => jsonResponse(ctx.state.capabilities),
  },
  {
    method: "GET",
    path: "/api/modules",
    handle: (ctx) => jsonResponse(ctx.state.modules),
  },
  {
    method: "GET",
    path: "/api/admin/organizations",
    handle: (ctx, req) =>
      pageResponse(ctx.state.adminOrganizations, req.searchParams),
  },
  {
    method: "GET",
    path: "/api/admin/feedback/summary",
    handle: (ctx, req) => {
      const redact = req.searchParams.get("redactPii") === "true";
      const summary = ctx.state.adminFeedbackSummary;
      return jsonResponse({
        ...summary,
        highlights: {
          latestNegative: summary.highlights.latestNegative.map((item) =>
            redactItemPii(item, redact),
          ),
        },
      });
    },
  },
  {
    method: "GET",
    path: "/api/admin/feedback/items",
    handle: (ctx, req) => {
      const redact = req.searchParams.get("redactPii") === "true";
      const filtered = ctx.state.adminFeedbackItems
        .filter((item) => matchesAdminFeedbackFilters(item, req.searchParams))
        .map((item) => redactItemPii(item, redact));
      const start = Number(req.searchParams.get("cursor") ?? 0);
      const end = start + Number(req.searchParams.get("limit") ?? 50);
      return jsonResponse({
        app: ctx.state.adminFeedbackSummary.app,
        items: filtered.slice(start, end),
        nextCursor: end < filtered.length ? String(end) : null,
        totalMatching: filtered.length,
      });
    },
  },
  {
    method: "GET",
    path: "/api/admin/feedback/rankings",
    handle: (ctx) => jsonResponse(ctx.state.adminFeedbackRankings),
  },
  {
    method: "PATCH",
    path: /^\/api\/admin\/feedback\/items\/([^/]+)\/([^/]+)$/,
    handle: (ctx, req, [rawSource, rawId]) => {
      const source = decodeURIComponent(rawSource);
      const id = decodeURIComponent(rawId);
      const patch = parseBody(FeedbackTriageUpdateRequestSchema, req.body);
      const found = ctx.state.adminFeedbackItems.find(
        (item) => item.source === source && item.id === id,
      );
      const nextStatus = patch.status ?? found?.status ?? "new";
      const nextNote =
        patch.triageNote !== undefined
          ? patch.triageNote
          : (found?.triageNote ?? null);
      const nextLinear =
        patch.linearIssueUrl !== undefined
          ? patch.linearIssueUrl
          : (found?.linearIssueUrl ?? null);
      if (found) {
        ctx.patch({
          adminFeedbackItems: ctx.state.adminFeedbackItems.map((item) =>
            item.source === source && item.id === id
              ? {
                  ...item,
                  status: nextStatus,
                  triageNote: nextNote,
                  linearIssueUrl: nextLinear,
                  updatedAt: ctx.iso,
                }
              : item,
          ),
        });
      }
      return jsonResponse({
        updated: true,
        source,
        id,
        status: nextStatus,
        triageNote: nextNote,
        linearIssueUrl: nextLinear,
        updatedAt: ctx.iso,
      });
    },
  },
];

const ORG_AND_WORKSPACE_ROUTES: ReadonlyArray<MockRoute> = [
  {
    method: "GET",
    path: "/api/organizations",
    handle: (ctx, req) =>
      pageResponse(ctx.state.organizations, req.searchParams),
  },
  {
    method: "POST",
    path: "/api/organizations",
    handle: (ctx, req) => {
      const data = parseBody(
        Schema.Struct({ name: Schema.String, slug: Schema.String }),
        req.body,
      );
      const id = ctx.nextId("org");
      ctx.state.organizations.push({ id, name: data.name, role: "owner" });
      ctx.state.workspaces.push({
        id: ctx.nextId("ws"),
        name: data.name,
        memberCount: 1,
        organizationId: id,
        createdAt: ctx.iso,
        updatedAt: null,
      });
      return jsonResponse({ id, name: data.name });
    },
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/([^/]+)$/,
    handle: (ctx, req, [orgId]) => {
      const data = parseBody(Schema.Struct({ name: Schema.String }), req.body);
      const found = ctx.state.organizations.find((o) => o.id === orgId);
      if (found) found.name = data.name;
      return jsonResponse({ id: orgId, name: data.name });
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/organizations\/([^/]+)$/,
    handle: (ctx, _req, [orgId]) => {
      ctx.patch({
        organizations: ctx.state.organizations.filter((o) => o.id !== orgId),
      });
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/transfer$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/permissions$/,
    handle: (ctx) => jsonResponse(ctx.state.permissions),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/([^/]+)\/workspaces$/,
    handle: (ctx) => jsonResponse(ctx.state.workspaces),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/([^/]+)\/workspaces$/,
    handle: (ctx, req, [orgId]) => {
      const data = parseBody(Schema.Struct({ name: Schema.String }), req.body);
      const created = {
        id: ctx.nextId("ws"),
        name: data.name,
        memberCount: 1,
        organizationId: orgId,
        createdAt: ctx.iso,
        updatedAt: null,
      };
      ctx.state.workspaces.push(created);
      return jsonResponse(created);
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/workspaces\/([^/]+)$/,
    handle: (ctx, _req, [wsId]) => {
      const found = ctx.state.workspaces.find((w) => w.id === wsId);
      return found
        ? jsonResponse(found)
        : failureResponse("not_found", "Workspace not found");
    },
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/workspaces\/([^/]+)$/,
    handle: (ctx, req, [wsId]) => {
      const data = parseBody(Schema.Struct({ name: Schema.String }), req.body);
      const found = ctx.state.workspaces.find((w) => w.id === wsId);
      if (!found) return failureResponse("not_found", "Workspace not found");
      found.name = data.name;
      return jsonResponse(found);
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/organizations\/[^/]+\/workspaces\/([^/]+)$/,
    handle: (ctx, _req, [wsId]) => {
      ctx.patch({
        workspaces: ctx.state.workspaces.filter((w) => w.id !== wsId),
      });
      return jsonResponse({ ok: true });
    },
  },
  {
    path: /^\/api\/organizations\/[^/]+\/workspaces\/[^/]+\/members/,
    handle: (ctx, req) =>
      req.method === "GET"
        ? jsonResponse(ctx.state.members)
        : jsonResponse({ ok: true }),
  },
];

const MEMBERS_AND_KEYS_ROUTES: ReadonlyArray<MockRoute> = [
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/members$/,
    handle: (ctx, req) => pageResponse(ctx.state.members, req.searchParams),
  },
  {
    method: "PATCH",
    path: /^\/api\/organizations\/[^/]+\/members\/([^/]+)$/,
    handle: (ctx, req, [memberId]) => {
      const data = parseBody(Schema.Struct({ role: Schema.String }), req.body);
      const found = ctx.state.members.find((m) => m.id === memberId);
      if (found) found.role = data.role;
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/organizations\/[^/]+\/members\/([^/]+)$/,
    handle: (ctx, _req, [memberId]) => {
      ctx.patch({
        members: ctx.state.members.filter((m) => m.id !== memberId),
      });
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/([^/]+)\/invitations$/,
    handle: (ctx) => jsonResponse(ctx.state.invitations),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/([^/]+)\/invitations$/,
    handle: (ctx, req, [orgId]) => {
      const data = parseBody(
        Schema.Struct({
          email: Schema.String,
          role: Schema.optional(Schema.String),
          workspaceId: Schema.optional(Schema.String),
        }),
        req.body,
      );
      const created = {
        id: ctx.nextId("inv"),
        organizationId: orgId,
        email: data.email,
        role: data.role ?? "member",
        teamId: data.workspaceId ?? null,
        status: "pending",
        expiresAt: ctx.iso,
        createdAt: ctx.iso,
        inviterId: ctx.state.identity.userId,
      };
      ctx.state.invitations.push(created);
      return jsonResponse(created);
    },
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/invitations\/([^/]+)\/revoke$/,
    handle: (ctx, _req, [invId]) => {
      ctx.patch({
        invitations: ctx.state.invitations.filter((i) => i.id !== invId),
      });
      return jsonResponse({ ok: true });
    },
  },
  {
    method: "POST",
    path: /^\/api\/invitations\/[^/]+\/accept$/,
    handle: () => jsonResponse({ ok: true }),
  },
  {
    method: "GET",
    path: /^\/api\/organizations\/[^/]+\/api-keys$/,
    handle: (ctx) => jsonResponse(ctx.state.apiKeys),
  },
  {
    method: "POST",
    path: /^\/api\/organizations\/[^/]+\/api-keys$/,
    handle: (ctx, req) => {
      const data = parseBody(Schema.Struct({ name: Schema.String }), req.body);
      const id = ctx.nextId("key");
      ctx.state.apiKeys.push({
        id,
        name: data.name,
        prefix: "tk_live",
        expiresAt: null,
        enabled: true,
        createdAt: ctx.iso,
      });
      return jsonResponse({ id, key: `tk_live_${id}_secret` });
    },
  },
  {
    method: "DELETE",
    path: /^\/api\/organizations\/[^/]+\/api-keys\/([^/]+)$/,
    handle: (ctx, _req, [keyId]) => {
      ctx.patch({
        apiKeys: ctx.state.apiKeys.filter((k) => k.id !== keyId),
      });
      return jsonResponse({ ok: true });
    },
  },
];

export function handleSystemAndAdmin(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(SYSTEM_AND_ADMIN_ROUTES, ctx, req);
}

export function handleOrganizationsAndWorkspaces(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(ORG_AND_WORKSPACE_ROUTES, ctx, req);
}

export function handleMembersAndApiKeys(
  ctx: MockHandlerContext,
  req: AppTestRequest,
): Response | undefined {
  return matchMockRoutes(MEMBERS_AND_KEYS_ROUTES, ctx, req);
}
