import { Organizations } from "@tx-agent-kit/organization";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import {
  ID,
  Member,
  Name,
  Ok,
  permission,
  Resource,
  signedIn,
  Tenant,
  Workspace,
  workspace,
} from "./shared";

export const workspaceOperations = {
  listWorkspaces: op(
    "listWorkspaces",
    "workspace list",
    "GET",
    "/api/organizations/:tenantId/workspaces",
    Tenant,
    Schema.Array(Workspace),
    signedIn((c, i) =>
      Effect.gen(function* () {
        const isAdmin = yield* permission(c, i.tenantId);
        return yield* inControl(
          c.env,
          Organizations.use((s) =>
            s.listTeams(i.tenantId, c.actor.userId, isAdmin),
          ),
          Organizations.Live,
        );
      })),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  createWorkspace: op(
    "createWorkspace",
    "workspace create",
    "POST",
    "/api/organizations/:tenantId/workspaces",
    Schema.Struct({ tenantId: ID, name: Name }),
    Workspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* attempt(() =>
          c.auth.api.createTeam({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, name: i.name },
          }),
        );
        return yield* workspace(c, i.tenantId, row.id);
      })),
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
  listWorkspaceMembers: op(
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
  getWorkspace: op(
    "getWorkspace",
    "workspace get",
    "GET",
    "/api/organizations/:tenantId/workspaces/:id",
    Resource,
    Workspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* workspace(c, i.tenantId, i.id);
        if (!(yield* permission(c, i.tenantId))) {
          const assigned = yield* inControl(
            c.env,
            Organizations.use((s) => s.findTeamMember(i.id, c.actor.userId)),
            Organizations.Live,
          );
          if (!assigned)
            return yield* failure("forbidden", "You are not assigned to this workspace.");
        }
        return row;
      })),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  updateWorkspace: op(
    "updateWorkspace",
    "workspace update",
    "PATCH",
    "/api/organizations/:tenantId/workspaces/:id",
    Schema.Struct({ tenantId: ID, id: ID, name: Name }),
    Workspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.updateTeam({
            headers: c.actor.headers,
            body: {
              teamId: i.id,
              data: { name: i.name, organizationId: i.tenantId },
            },
          }),
        );
        return yield* workspace(c, i.tenantId, i.id);
      })),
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
  deleteWorkspace: op(
    "deleteWorkspace",
    "workspace delete",
    "DELETE",
    "/api/organizations/:tenantId/workspaces/:id",
    Resource,
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.removeTeam({
            headers: c.actor.headers,
            body: { teamId: i.id, organizationId: i.tenantId },
          }),
        );
        return { ok: true };
      })),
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
  assignWorkspaceMember: op(
    "assignWorkspaceMember",
    "workspace assign",
    "POST",
    "/api/organizations/:tenantId/workspaces/:id/members",
    Schema.Struct({ tenantId: ID, id: ID, userId: ID }),
    Ok,
    signedIn((c, i) =>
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
            headers: c.actor.headers,
            body: {
              teamId: i.id,
              userId: i.userId,
              organizationId: i.tenantId,
            },
          }),
        );
        return { ok: true };
      })),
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
  unassignWorkspaceMember: op(
    "unassignWorkspaceMember",
    "workspace unassign",
    "DELETE",
    "/api/organizations/:tenantId/workspaces/:id/members/:userId",
    Schema.Struct({ tenantId: ID, id: ID, userId: ID }),
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* workspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.removeTeamMember({
            headers: c.actor.headers,
            body: {
              teamId: i.id,
              userId: i.userId,
              organizationId: i.tenantId,
            },
          }),
        );
        return { ok: true };
      })),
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
};
