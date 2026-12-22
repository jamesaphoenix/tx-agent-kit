import { MemberListQuery, OrganizationListQuery, Organizations } from "@tx-agent-kit/organization";
import { attempt, failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl, type ApplicationContext, type SignedInContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import { bootstrapOrganization, createOrganization } from "../../workflows/create-organization";
import { deleteOrganization } from "../../workflows/delete-organization";
import * as contract from "./contract";

const organizations = <A>(
  c: ApplicationContext,
  fn: (s: typeof Organizations.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, Organizations.use(fn), Organizations.Live);

/** Better Auth owns members, teams and invitations; these calls only report success. */
const authCall = <A>(call: () => Promise<A>) => attempt(call).pipe(Effect.as({ ok: true }));

const callerRoles = (c: SignedInContext, tenantId: string) =>
  organizations(c, (s) => s.authorize(c.actor.userId, tenantId)).pipe(
    Effect.map((membership) => {
      const roles = membership.role.split(",");
      const owner = roles.includes("owner");
      return { admin: owner || roles.includes("admin"), owner };
    }),
  );

/** Whether the caller manages this organization, checked against its current membership. */
const canManage = (c: SignedInContext, tenantId: string) =>
  organizations(c, (s) => s.authorize(c.actor.userId, tenantId, true)).pipe(
    Effect.as(true),
    Effect.catchTag("DomainError", (error) =>
      error.code === "forbidden" ? Effect.succeed(false) : Effect.fail(error),
    ),
  );

const findWorkspace = (c: ApplicationContext, tenantId: string, id: string) =>
  organizations(c, (s) => s.findTeam(tenantId, id)).pipe(
    Effect.flatMap((row) =>
      row ? Effect.succeed(row) : Effect.fail(failure("not_found", "Workspace not found.")),
    ),
  );

export const organizationsOperations = {
  listOrganizations: implement(
    contract.listOrganizations,
    signedIn((c, i) =>
      organizations(c, (s) =>
        listItems(i, OrganizationListQuery, (query) => s.listPage(c.actor.userId, query)),
      ),
    ),
  ),
  createOrganization: implement(contract.createOrganization, signedIn(createOrganization)),
  bootstrapOrganization: implement(contract.bootstrapOrganization, (c, i) => bootstrapOrganization(c, i.tenantId)),
  updateOrganization: implement(
    contract.updateOrganization,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const updated = yield* attempt(() =>
          c.auth.api.updateOrganization({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, data: { name: i.name } },
          }),
        );
        if (!updated) return yield* failure("not_found", "Organization not found.");
        return updated;
      }),
    ),
  ),
  deleteOrganization: implement(
    contract.deleteOrganization,
    signedIn((c, i) => deleteOrganization(c, i.tenantId)),
  ),
  transferOwnership: implement(
    contract.transferOwnership,
    signedIn((c, i) =>
      organizations(c, (s) => s.transferOwnership(c.actor.userId, i.tenantId, i.id)),
    ),
  ),
};

export const workspaceOperations = {
  listWorkspaces: implement(
    contract.listWorkspaces,
    signedIn((c, i) =>
      Effect.flatMap(canManage(c, i.tenantId), (manages) =>
        organizations(c, (s) => s.listTeams(i.tenantId, c.actor.userId, manages)),
      ),
    ),
  ),
  createWorkspace: implement(
    contract.createWorkspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* attempt(() =>
          c.auth.api.createTeam({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, name: i.name },
          }),
        );
        return yield* findWorkspace(c, i.tenantId, row.id);
      }),
    ),
  ),
  listWorkspaceMembers: implement(contract.listWorkspaceMembers, (c, i) =>
    organizations(c, (s) => s.listTeamMembersWithUsers(i.tenantId, i.workspaceId)),
  ),
  getWorkspace: implement(
    contract.getWorkspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* findWorkspace(c, i.tenantId, i.id);
        if (yield* canManage(c, i.tenantId)) return row;
        const assigned = yield* organizations(c, (s) => s.findTeamMember(i.id, c.actor.userId));
        if (!assigned)
          return yield* failure("forbidden", "You are not assigned to this workspace.");
        return row;
      }),
    ),
  ),
  updateWorkspace: implement(
    contract.updateWorkspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* findWorkspace(c, i.tenantId, i.id);
        yield* attempt(() =>
          c.auth.api.updateTeam({
            headers: c.actor.headers,
            body: { teamId: i.id, data: { name: i.name, organizationId: i.tenantId } },
          }),
        );
        return yield* findWorkspace(c, i.tenantId, i.id);
      }),
    ),
  ),
  deleteWorkspace: implement(
    contract.deleteWorkspace,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* findWorkspace(c, i.tenantId, i.id);
        return yield* authCall(() =>
          c.auth.api.removeTeam({
            headers: c.actor.headers,
            body: { teamId: i.id, organizationId: i.tenantId },
          }),
        );
      }),
    ),
  ),
  assignWorkspaceMember: implement(
    contract.assignWorkspaceMember,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* findWorkspace(c, i.tenantId, i.id);
        yield* organizations(c, (s) => s.authorize(i.userId, i.tenantId)).pipe(
          Effect.catchTag("DomainError", (error) =>
            Effect.fail(
              error.code === "forbidden"
                ? failure("not_found", "Organization member not found.")
                : error,
            ),
          ),
        );
        return yield* authCall(() =>
          c.auth.api.addTeamMember({
            headers: c.actor.headers,
            body: { teamId: i.id, userId: i.userId, organizationId: i.tenantId },
          }),
        );
      }),
    ),
  ),
  unassignWorkspaceMember: implement(
    contract.unassignWorkspaceMember,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* findWorkspace(c, i.tenantId, i.id);
        return yield* authCall(() =>
          c.auth.api.removeTeamMember({
            headers: c.actor.headers,
            body: { teamId: i.id, userId: i.userId, organizationId: i.tenantId },
          }),
        );
      }),
    ),
  ),
};

export const membersOperations = {
  listMembers: implement(contract.listMembers, (c, i) =>
    organizations(c, (s) =>
      listItems(i, MemberListQuery, (query) => s.membersPage(i.tenantId, query)),
    ),
  ),
  updateMember: implement(
    contract.updateMember,
    signedIn((c, i) =>
      authCall(() =>
        c.auth.api.updateMemberRole({
          headers: c.actor.headers,
          body: { organizationId: i.tenantId, memberId: i.id, role: i.role },
        }),
      ),
    ),
  ),
  removeMember: implement(
    contract.removeMember,
    signedIn((c, i) =>
      authCall(() =>
        c.auth.api.removeMember({
          headers: c.actor.headers,
          body: { organizationId: i.tenantId, memberIdOrEmail: i.id },
        }),
      ),
    ),
  ),
  createInvitation: implement(
    contract.createInvitation,
    signedIn((c, i) =>
      Effect.gen(function* () {
        if (i.workspaceId) yield* findWorkspace(c, i.tenantId, i.workspaceId);
        const invitation = yield* attempt(() =>
          c.auth.api.createInvitation({
            headers: c.actor.headers,
            body: {
              organizationId: i.tenantId,
              email: i.email.trim().toLowerCase(),
              role: i.role,
              teamId: i.workspaceId,
              resend: i.resend,
            },
          }),
        );
        return { ...invitation, teamId: invitation.teamId ?? null };
      }),
    ),
  ),
};

export const invitesOperations = {
  listInvitations: implement(contract.listInvitations, (c, i) =>
    organizations(c, (s) => s.listInvitations(i.tenantId)),
  ),
  revokeInvitation: implement(
    contract.revokeInvitation,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* organizations(c, (s) => s.findInvitation(i.tenantId, i.id));
        if (!row) return yield* failure("not_found", "Invitation not found.");
        return yield* authCall(() =>
          c.auth.api.cancelInvitation({
            headers: c.actor.headers,
            body: { invitationId: i.id },
          }),
        );
      }),
    ),
  ),
  acceptInvitation: implement(
    contract.acceptInvitation,
    signedIn((c, i) =>
      authCall(() =>
        c.auth.api.acceptInvitation({
          headers: c.actor.headers,
          body: { invitationId: i.id },
        }),
      ),
    ),
  ),
};

export const permissionsOperations = {
  getPermissions: implement(
    contract.getPermissions,
    signedIn((c, i) => callerRoles(c, i.tenantId)),
  ),
};
