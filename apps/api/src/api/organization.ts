import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const organizationsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "organizations",
  (handlers) =>
    handlers
      .handle("listOrganizations", (req) =>
        runAuthed(operationsById.listOrganizations, req.query),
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
        runAuthed(operationsById.listNotifications, { ...req.params, ...req.query }),
      )
      .handle("listAuditLog", (req) =>
        runAuthed(operationsById.listAuditLog, { ...req.params, ...req.query }),
      ),
);

export const workspaceHandlers = HttpApiBuilder.group(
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

export const membersHandlers = HttpApiBuilder.group(EdgeApi, "members", (handlers) =>
  handlers
    .handle("listMembers", (req) =>
      runAuthed(operationsById.listMembers, { ...req.params, ...req.query }),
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

export const invitesHandlers = HttpApiBuilder.group(EdgeApi, "invites", (handlers) =>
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

export const permissionsHandlers = HttpApiBuilder.group(
  EdgeApi,
  "permissions",
  (handlers) =>
    handlers.handle("getPermissions", (req) =>
      runAuthed(operationsById.getPermissions, { ...req.params }),
    ),
);
