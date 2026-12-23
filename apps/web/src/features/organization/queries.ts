import {
  AppApi,
  MemberWithProfileSchema,
  OrganizationSummary,
  readEveryPage,
} from "@tx-agent-kit/application/api";
import { Effect, Layer, Schema } from "effect";
import { HttpApiClientError } from "effect/http-api";
import { Query, UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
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
      api: AppApi,
      group: "organizations",
      endpoint: "listOrganizations",
    }).error,
    staleTime: "1 minute",
    tags: [OrganizationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AppClient;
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
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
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
      api: AppApi,
      group: "members",
      endpoint: "listMembers",
    }).error,
    staleTime: "30 seconds",
    tags: [MembersTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AppClient;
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
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "createOrganization",
    invalidates: () => [OrganizationsTag, WorkspacesTag],
  },
) {}

export class UpdateOrganizationCommand extends UiHttpApi.CommandService<UpdateOrganizationCommand>()(
  "organizations/Update",
  {
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "updateOrganization",
    invalidates: () => [OrganizationsTag],
  },
) {}

export class DeleteOrganizationCommand extends UiHttpApi.CommandService<DeleteOrganizationCommand>()(
  "organizations/Delete",
  {
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "deleteOrganization",
    invalidates: () => [OrganizationsTag],
  },
) {}

export class TransferOwnershipCommand extends UiHttpApi.CommandService<TransferOwnershipCommand>()(
  "organizations/Transfer",
  {
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "transferOwnership",
    invalidates: () => [OrganizationsTag, PermissionsTag, MembersTag],
  },
) {}

export class BootstrapOrganizationCommand extends UiHttpApi.CommandService<BootstrapOrganizationCommand>()(
  "organizations/Bootstrap",
  {
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "bootstrapOrganization",
    invalidates: () => [CreditsTag],
  },
) {}

export class CreateWorkspaceCommand extends UiHttpApi.CommandService<CreateWorkspaceCommand>()(
  "workspaces/Create",
  {
    api: AppApi,
    client: AppClient,
    group: "workspace",
    endpoint: "createWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class UpdateWorkspaceCommand extends UiHttpApi.CommandService<UpdateWorkspaceCommand>()(
  "workspaces/Update",
  {
    api: AppApi,
    client: AppClient,
    group: "workspace",
    endpoint: "updateWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class DeleteWorkspaceCommand extends UiHttpApi.CommandService<DeleteWorkspaceCommand>()(
  "workspaces/Delete",
  {
    api: AppApi,
    client: AppClient,
    group: "workspace",
    endpoint: "deleteWorkspace",
    invalidates: () => [WorkspacesTag],
  },
) {}

export class AssignWorkspaceMemberCommand extends UiHttpApi.CommandService<AssignWorkspaceMemberCommand>()(
  "workspaces/AssignMember",
  {
    api: AppApi,
    client: AppClient,
    group: "workspace",
    endpoint: "assignWorkspaceMember",
    invalidates: () => [WorkspacesTag, MembersTag],
  },
) {}

export class UnassignWorkspaceMemberCommand extends UiHttpApi.CommandService<UnassignWorkspaceMemberCommand>()(
  "workspaces/UnassignMember",
  {
    api: AppApi,
    client: AppClient,
    group: "workspace",
    endpoint: "unassignWorkspaceMember",
    invalidates: () => [WorkspacesTag, MembersTag],
  },
) {}

export class UpdateMemberRoleCommand extends UiHttpApi.CommandService<UpdateMemberRoleCommand>()(
  "members/UpdateRole",
  {
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
    group: "members",
    endpoint: "removeMember",
    invalidates: () => [MembersTag, WorkspacesTag],
  },
) {}

export class CreateInvitationCommand extends UiHttpApi.CommandService<CreateInvitationCommand>()(
  "members/Invite",
  {
    api: AppApi,
    client: AppClient,
    group: "members",
    endpoint: "createInvitation",
    invalidates: () => [InvitationsTag],
  },
) {}

export class RevokeInvitationCommand extends UiHttpApi.CommandService<RevokeInvitationCommand>()(
  "invites/Revoke",
  {
    api: AppApi,
    client: AppClient,
    group: "invites",
    endpoint: "revokeInvitation",
    invalidates: () => [InvitationsTag],
  },
) {}

export class AcceptInvitationCommand extends UiHttpApi.CommandService<AcceptInvitationCommand>()(
  "invites/Accept",
  {
    api: AppApi,
    client: AppClient,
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
