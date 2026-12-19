import { Organizations } from "@tx-agent-kit/organization";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import {
  actor,
  ID,
  Member,
  Name,
  Ok,
  permission,
  Resource,
  Tenant,
  Workspace,
  workspace,
} from "./shared";

export const workspaceOperations = [
  op(
    "listWorkspaces",
    "workspace list",
    "GET",
    "/api/organizations/:tenantId/workspaces",
    Tenant,
    Schema.Array(Workspace),
    (c, i) =>
      Effect.gen(function* () {
        const isAdmin = yield* permission(c, i.tenantId);
        return yield* inControl(
          c.env,
          Organizations.use((s) =>
            s.listTeams(i.tenantId, actor(c).userId, isAdmin),
          ),
          Organizations.Live,
        );
      }),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "createWorkspace",
    "workspace create",
    "POST",
    "/api/organizations/:tenantId/workspaces",
    Schema.Struct({ tenantId: ID, name: Name }),
    Workspace,
    (c, i) =>
      Effect.gen(function* () {
        const row = yield* attempt(() =>
          c.auth.api.createTeam({
            headers: actor(c).headers,
            body: { organizationId: i.tenantId, name: i.name },
          }),
        );
        return yield* workspace(c, i.tenantId, row.id);
      }),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "listWorkspaceMembers",
    "workspace members",
    "GET",
    "/api/organizations/:tenantId/workspaces/:workspaceId/members",
    Schema.Struct({ tenantId: ID, workspaceId: ID }),
    Schema.Array(Member),
    (c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          s.listTeamMembersWithUsers(i.tenantId, i.workspaceId),
        ),
        Organizations.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "getWorkspace",
    "workspace get",
    "GET",
    "/api/organizations/:tenantId/workspaces/:id",
    Resource,
    Workspace,
    (c, i) =>
      Effect.gen(function* () {
        const row = yield* workspace(c, i.tenantId, i.id);
        if (!(yield* permission(c, i.tenantId))) {
          const assigned = yield* inControl(
            c.env,
            Organizations.use((s) => s.findTeamMember(i.id, actor(c).userId)),
            Organizations.Live,
          );
          if (!assigned)
            return yield* failure("forbidden", "You are not assigned to this workspace.");
        }
        return row;
      }),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "updateWorkspace",
    "workspace update",
    "PATCH",
    "/api/organizations/:tenantId/workspaces/:id",
    Schema.Struct({ tenantId: ID, id: ID, name: Name }),
    Workspace,
    (c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.updateTeam({
            headers: actor(c).headers,
            body: {
              teamId: i.id,
              data: { name: i.name, organizationId: i.tenantId },
            },
          }),
        );
        return yield* workspace(c, i.tenantId, i.id);
      }),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "deleteWorkspace",
    "workspace delete",
    "DELETE",
    "/api/organizations/:tenantId/workspaces/:id",
    Resource,
    Ok,
    (c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.removeTeam({
            headers: actor(c).headers,
            body: { teamId: i.id, organizationId: i.tenantId },
          }),
        );
        return { ok: true };
      }),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      admin: true,
    },
  ),
  op(
    "assignWorkspaceMember",
    "workspace assign",
    "POST",
    "/api/organizations/:tenantId/workspaces/:id/members",
    Schema.Struct({ tenantId: ID, id: ID, userId: ID }),
    Ok,
    (c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* inControl(
          c.env,
          Organizations.use((s) => s.authorize(i.userId, i.tenantId)),
          Organizations.Live,
        ).pipe(
          Effect.catchTag("DomainError", (error) =>
            error.code === "forbidden"
              ? Effect.fail(
                  failure("not_found", "Organization member not found."),
                )
              : Effect.fail(error),
          ),
        );
        yield* attempt(() =>
          c.auth.api.addTeamMember({
            headers: actor(c).headers,
            body: {
              teamId: i.id,
              userId: i.userId,
              organizationId: i.tenantId,
            },
          }),
        );
        return { ok: true };
      }),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "unassignWorkspaceMember",
    "workspace unassign",
    "DELETE",
    "/api/organizations/:tenantId/workspaces/:id/members/:userId",
    Schema.Struct({ tenantId: ID, id: ID, userId: ID }),
    Ok,
    (c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.removeTeamMember({
            headers: actor(c).headers,
            body: {
              teamId: i.id,
              userId: i.userId,
              organizationId: i.tenantId,
            },
          }),
        );
        return { ok: true };
      }),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      admin: true,
    },
  ),
];
