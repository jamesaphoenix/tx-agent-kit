// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { invitation, member, organization, team, teamMember } from "./schema";

export const organizationFactory = makeTableFactory(organization);

export const teamFactory = makeTableFactory(team, {
  required: ["organizationId"],
});

export const teamMemberFactory = makeTableFactory(teamMember, {
  required: ["teamId", "userId"],
});

export const memberFactory = makeTableFactory(member, {
  required: ["organizationId", "userId"],
});

export const invitationFactory = makeTableFactory(invitation, {
  required: ["organizationId", "inviterId"],
  defaults: () => ({
    expiresAt: new Date(Date.now() + 86400000),
  }),
});

export const createOrganizationFactory = organizationFactory.buildInsert;
export const createTeamFactory = teamFactory.buildInsert;
export const createTeamMemberFactory = teamMemberFactory.buildInsert;
export const createMemberFactory = memberFactory.buildInsert;
export const createInvitationFactory = invitationFactory.buildInsert;

export const testFactories = {
  organization: createOrganizationFactory,
  team: createTeamFactory,
  team_member: createTeamMemberFactory,
  member: createMemberFactory,
  invitation: createInvitationFactory,
};
