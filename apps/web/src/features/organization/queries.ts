import {
  EdgeApi,
  MemberWithProfileSchema,
  OrganizationSummary,
  readEveryPage,
} from "@tx-agent-kit/application/api";
import { Effect, Layer, Schema } from "effect";
import { HttpApiClientError } from "effect/http-api";
import { Query, UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import {
  CreditsTag,
  InvitationsTag,
  MembersTag,
  OrganizationsTag,
  PermissionsTag,
  WorkspacesTag,
} from "@/lib/query-tags";

/** Every organization of the signed-in user: the switcher has no pages. */
export class OrganizationsQuery extends Query.Service<OrganizationsQuery>()(
  "organizations/List",
  {
    success: Schema.Array(OrganizationSummary),
    error: UiHttpApi.schemas({
      api: EdgeApi,
      group: "organizations",
      endpoint: "listOrganizations",
    }).error,
    staleTime: "1 minute",
    tags: [OrganizationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* EdgeClient;
      return () =>
        HttpApiClientError.wrap(
          readEveryPage((query) => client.organizations.listOrganizations({ query })),
        );
    }),
  );
}

export class PermissionsQuery extends UiHttpApi.QueryService<PermissionsQuery>()(
  "permissions/Get",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "permissions",
    endpoint: "getPermissions",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [PermissionsTag],
  },
) {}

export class WorkspacesQuery extends UiHttpApi.QueryService<WorkspacesQuery>()(
  "workspaces/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "listWorkspaces",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [WorkspacesTag],
  },
) {}

export class WorkspaceMembersQuery extends UiHttpApi.QueryService<WorkspaceMembersQuery>()(
  "workspaces/Members",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "listWorkspaceMembers",
    args: { tenantId: Schema.String, workspaceId: Schema.String },
    request: ({ tenantId, workspaceId }) => ({
      params: { tenantId, workspaceId },
    }),
    staleTime: "30 seconds",
    tags: [WorkspacesTag, MembersTag],
  },
) {}

export class MembersQuery extends UiHttpApi.QueryService<MembersQuery>()(
  "members/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "members",
    endpoint: "listMembers",
    staleTime: "30 seconds",
    tags: [MembersTag],
  },
) {}

/** Every member of an organization, for a select that offers them all. */
export class AllMembersQuery extends Query.Service<AllMembersQuery>()(
  "members/All",
  {
    args: { tenantId: Schema.String },
    success: Schema.Array(MemberWithProfileSchema),
    error: UiHttpApi.schemas({
      api: EdgeApi,
      group: "members",
      endpoint: "listMembers",
    }).error,
    staleTime: "30 seconds",
    tags: [MembersTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* EdgeClient;
      return ({ tenantId }) =>
        HttpApiClientError.wrap(
          readEveryPage((query) => client.members.listMembers({ params: { tenantId }, query })),
        );
    }),
  );
}

export class InvitationsQuery extends UiHttpApi.QueryService<InvitationsQuery>()(
  "invites/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "invites",
    endpoint: "listInvitations",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [InvitationsTag],
  },
) {}

export class CreateOrganizationCommand extends UiHttpApi.CommandService<CreateOrganizationCommand>()(
  "organizations/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "createOrganization",
    invalidates: () => [OrganizationsTag, WorkspacesTag],
  },
) {}

export class UpdateOrganizationCommand extends UiHttpApi.CommandService<UpdateOrganizationCommand>()(
  "organizations/Update",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "updateOrganization",
    invalidates: () => [OrganizationsTag],
  },
) {}

export class DeleteOrganizationCommand extends UiHttpApi.CommandService<DeleteOrganizationCommand>()(
  "organizations/Delete",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "deleteOrganization",
    invalidates: () => [OrganizationsTag],
  },
) {}

export class TransferOwnershipCommand extends UiHttpApi.CommandService<TransferOwnershipCommand>()(
  "organizations/Transfer",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "transferOwnership",
    invalidates: () => [OrganizationsTag, PermissionsTag, MembersTag],
  },
) {}

export class BootstrapOrganizationCommand extends UiHttpApi.CommandService<BootstrapOrganizationCommand>()(
  "organizations/Bootstrap",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "bootstrapOrganization",
    invalidates: () => [CreditsTag],
  },
) {}

export class CreateWorkspaceCommand extends UiHttpApi.CommandService<CreateWorkspaceCommand>()(
  "workspaces/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "createWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class UpdateWorkspaceCommand extends UiHttpApi.CommandService<UpdateWorkspaceCommand>()(
  "workspaces/Update",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "updateWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class DeleteWorkspaceCommand extends UiHttpApi.CommandService<DeleteWorkspaceCommand>()(
  "workspaces/Delete",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "deleteWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class AssignWorkspaceMemberCommand extends UiHttpApi.CommandService<AssignWorkspaceMemberCommand>()(
  "workspaces/AssignMember",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "assignWorkspaceMember",
    invalidates: () => [WorkspacesTag, MembersTag],
  },
) {}

export class UnassignWorkspaceMemberCommand extends UiHttpApi.CommandService<UnassignWorkspaceMemberCommand>()(
  "workspaces/UnassignMember",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "workspace",
    endpoint: "unassignWorkspaceMember",
    invalidates: () => [WorkspacesTag, MembersTag],
  },
) {}

export class UpdateMemberRoleCommand extends UiHttpApi.CommandService<UpdateMemberRoleCommand>()(
  "members/UpdateRole",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "members",
    endpoint: "updateMember",
    // The caller may have changed their own role, so their permissions and
    // organization list role are stale too.
    invalidates: () => [MembersTag, PermissionsTag, OrganizationsTag],
  },
) {}

export class RemoveMemberCommand extends UiHttpApi.CommandService<RemoveMemberCommand>()(
  "members/Remove",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "members",
    endpoint: "removeMember",
    invalidates: () => [MembersTag, WorkspacesTag],
  },
) {}

export class CreateInvitationCommand extends UiHttpApi.CommandService<CreateInvitationCommand>()(
  "members/Invite",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "members",
    endpoint: "createInvitation",
    invalidates: () => [InvitationsTag],
  },
) {}

export class RevokeInvitationCommand extends UiHttpApi.CommandService<RevokeInvitationCommand>()(
  "invites/Revoke",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "invites",
    endpoint: "revokeInvitation",
    invalidates: () => [InvitationsTag],
  },
) {}

export class AcceptInvitationCommand extends UiHttpApi.CommandService<AcceptInvitationCommand>()(
  "invites/Accept",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "invites",
    endpoint: "acceptInvitation",
    invalidates: () => [OrganizationsTag, InvitationsTag],
  },
) {}

export const OrganizationLayer = Layer.mergeAll(
  OrganizationsQuery.layer,
  PermissionsQuery.layer,
  WorkspacesQuery.layer,
  WorkspaceMembersQuery.layer,
  MembersQuery.layer,
  AllMembersQuery.layer,
  InvitationsQuery.layer,
  CreateOrganizationCommand.layer,
  UpdateOrganizationCommand.layer,
  DeleteOrganizationCommand.layer,
  TransferOwnershipCommand.layer,
  BootstrapOrganizationCommand.layer,
  CreateWorkspaceCommand.layer,
  UpdateWorkspaceCommand.layer,
  DeleteWorkspaceCommand.layer,
  AssignWorkspaceMemberCommand.layer,
  UnassignWorkspaceMemberCommand.layer,
  UpdateMemberRoleCommand.layer,
  RemoveMemberCommand.layer,
  CreateInvitationCommand.layer,
  RevokeInvitationCommand.layer,
  AcceptInvitationCommand.layer,
);
