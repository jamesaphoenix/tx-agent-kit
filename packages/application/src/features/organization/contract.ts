import { CreditAccountSchema } from "@domains/credits/api";
import {
  InvitationSchema,
  MemberListQuery,
  MemberSchema,
  OrganizationListQuery,
  OrganizationSummary,
  TeamSchema,
} from "@domains/organization/api";
import { Effect, Schema } from "effect";
import {
  ApiEmail,
  ApiId,
  ApiName,
  ApiOkSchema,
  bodyContract,
  contract,
  DELETE,
  idParams,
  listContract,
  READ,
  resourceParams,
  rootBodyContract,
  rootListContract,
  signedInGroup,
  tenantParams,
  workspaceParams,
  WRITE,
} from "../../platform/contract";

export const ApiRoleSchema = Schema.Literals(["member", "admin"]);

export const MemberWithProfileSchema = MemberSchema.pipe(
  Schema.fieldsAssign({ name: Schema.String, email: Schema.String }),
);

export const listOrganizations = rootListContract({
  id: "listOrganizations",
  group: "organizations",
  command: "org list",
  path: "/api/organizations",
  access: "user",
  effects: READ,
  query: OrganizationListQuery,
  item: OrganizationSummary,
});

export const createOrganization = rootBodyContract("POST", {
  id: "createOrganization",
  group: "organizations",
  command: "org create",
  path: "/api/organizations",
  access: "user",
  effects: WRITE,
  body: Schema.Struct({ name: ApiName, slug: ApiName }),
  output: Schema.Struct({ id: ApiId, name: ApiName }),
});

export const bootstrapOrganization = contract("POST", {
  id: "bootstrapOrganization",
  group: "organizations",
  command: "org bootstrap",
  path: "/api/organizations/:tenantId/bootstrap",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  output: CreditAccountSchema,
});

export const updateOrganization = bodyContract("PATCH", {
  id: "updateOrganization",
  group: "organizations",
  command: "org update",
  path: "/api/organizations/:tenantId",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({ name: ApiName }),
  output: Schema.Struct({ id: ApiId, name: ApiName }),
});

export const deleteOrganization = contract("DELETE", {
  id: "deleteOrganization",
  group: "organizations",
  command: "org delete",
  path: "/api/organizations/:tenantId",
  access: "owner",
  effects: DELETE,
  params: tenantParams,
  output: ApiOkSchema,
});

export const transferOwnership = bodyContract("POST", {
  id: "transferOwnership",
  group: "organizations",
  command: "org transfer",
  path: "/api/organizations/:tenantId/transfer",
  access: "owner",
  // The old owner cannot take it back.
  effects: { ...WRITE, destructive: true },
  params: tenantParams,
  body: Schema.Struct({ id: ApiId }),
  output: ApiOkSchema,
});

export const listWorkspaces = contract("GET", {
  id: "listWorkspaces",
  group: "workspace",
  command: "workspace list",
  path: "/api/organizations/:tenantId/workspaces",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(TeamSchema),
});

export const createWorkspace = bodyContract("POST", {
  id: "createWorkspace",
  group: "workspace",
  command: "workspace create",
  path: "/api/organizations/:tenantId/workspaces",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({ name: ApiName }),
  output: TeamSchema,
});

export const listWorkspaceMembers = contract("GET", {
  id: "listWorkspaceMembers",
  group: "workspace",
  command: "workspace members",
  path: "/api/organizations/:tenantId/workspaces/:workspaceId/members",
  access: "member",
  effects: READ,
  params: workspaceParams,
  output: Schema.Array(MemberWithProfileSchema),
});

export const getWorkspace = contract("GET", {
  id: "getWorkspace",
  group: "workspace",
  command: "workspace get",
  path: "/api/organizations/:tenantId/workspaces/:id",
  access: "member",
  effects: READ,
  params: resourceParams,
  output: TeamSchema,
});

export const updateWorkspace = bodyContract("PATCH", {
  id: "updateWorkspace",
  group: "workspace",
  command: "workspace update",
  path: "/api/organizations/:tenantId/workspaces/:id",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({ name: ApiName }),
  output: TeamSchema,
});

export const deleteWorkspace = contract("DELETE", {
  id: "deleteWorkspace",
  group: "workspace",
  command: "workspace delete",
  path: "/api/organizations/:tenantId/workspaces/:id",
  access: "admin",
  effects: DELETE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const assignWorkspaceMember = bodyContract("POST", {
  id: "assignWorkspaceMember",
  group: "workspace",
  command: "workspace assign",
  path: "/api/organizations/:tenantId/workspaces/:id/members",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({ userId: ApiId }),
  output: ApiOkSchema,
});

export const unassignWorkspaceMember = contract("DELETE", {
  id: "unassignWorkspaceMember",
  group: "workspace",
  command: "workspace unassign",
  path: "/api/organizations/:tenantId/workspaces/:id/members/:userId",
  access: "admin",
  effects: DELETE,
  params: { tenantId: ApiId, id: ApiId, userId: ApiId },
  output: ApiOkSchema,
});

export const listMembers = listContract({
  id: "listMembers",
  group: "members",
  command: "members list",
  path: "/api/organizations/:tenantId/members",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: MemberListQuery,
  item: MemberWithProfileSchema,
});

export const updateMember = bodyContract("PATCH", {
  id: "updateMember",
  group: "members",
  command: "members role",
  path: "/api/organizations/:tenantId/members/:id",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({ role: ApiRoleSchema }),
  output: ApiOkSchema,
});

export const removeMember = contract("DELETE", {
  id: "removeMember",
  group: "members",
  command: "members remove",
  path: "/api/organizations/:tenantId/members/:id",
  access: "admin",
  effects: DELETE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const createInvitation = bodyContract("POST", {
  id: "createInvitation",
  group: "members",
  command: "members invite",
  path: "/api/organizations/:tenantId/invitations",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({
    email: ApiEmail,
    role: ApiRoleSchema.pipe(Schema.withDecodingDefaultType(Effect.succeed("member" as const))),
    workspaceId: Schema.optional(ApiId),
    resend: Schema.optional(Schema.Boolean),
  }),
  output: InvitationSchema,
});

export const listInvitations = contract("GET", {
  id: "listInvitations",
  group: "invites",
  command: "invites list",
  path: "/api/organizations/:tenantId/invitations",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(InvitationSchema),
});

export const revokeInvitation = contract("POST", {
  id: "revokeInvitation",
  group: "invites",
  command: "invites revoke",
  path: "/api/organizations/:tenantId/invitations/:id/revoke",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const acceptInvitation = contract("POST", {
  id: "acceptInvitation",
  group: "invites",
  command: "invites accept",
  path: "/api/invitations/:id/accept",
  access: "user",
  effects: WRITE,
  params: idParams,
  output: ApiOkSchema,
});

export const getPermissions = contract("GET", {
  id: "getPermissions",
  group: "permissions",
  command: "permissions get",
  path: "/api/organizations/:tenantId/permissions",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Struct({
    admin: Schema.Boolean,
    owner: Schema.Boolean,
  }),
});

export const organizationsContracts = [
  listOrganizations,
  createOrganization,
  bootstrapOrganization,
  updateOrganization,
  deleteOrganization,
  transferOwnership,
] as const;

export const workspaceContracts = [
  listWorkspaces,
  createWorkspace,
  listWorkspaceMembers,
  getWorkspace,
  updateWorkspace,
  deleteWorkspace,
  assignWorkspaceMember,
  unassignWorkspaceMember,
] as const;
export const workspaceGroup = signedInGroup("workspace", workspaceContracts);

export const membersContracts = [
  listMembers,
  updateMember,
  removeMember,
  createInvitation,
] as const;
export const membersGroup = signedInGroup("members", membersContracts);

export const invitesContracts = [listInvitations, revokeInvitation, acceptInvitation] as const;
export const invitesGroup = signedInGroup("invites", invitesContracts);

export const permissionsContracts = [getPermissions] as const;
export const permissionsGroup = signedInGroup("permissions", permissionsContracts);
