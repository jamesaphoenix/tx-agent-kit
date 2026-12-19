import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const OrganizationSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  logo: Schema.NullOr(Schema.String),
  createdAt: Schema.DateFromString,
  metadata: Schema.NullOr(Schema.String),
});
export type OrganizationRecord = typeof OrganizationSchema.Type;

export const TeamSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  memberCount: Schema.Int,
  organizationId: Schema.String,
  createdAt: Schema.DateFromString,
  updatedAt: Schema.NullOr(Schema.DateFromString),
});
export type TeamRecord = typeof TeamSchema.Type;

/** Public team member schema omitting internal uniqueness column. */
export const TeamMemberPublicSchema = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  userId: Schema.String,
  createdAt: Schema.NullOr(Schema.DateFromString),
});
export type TeamMemberPublic = typeof TeamMemberPublicSchema.Type;

export const MemberSchema = Schema.Struct({
  id: Schema.String,
  organizationId: Schema.String,
  userId: Schema.String,
  role: Schema.String,
  createdAt: Schema.DateFromString,
});
export type MemberRecord = typeof MemberSchema.Type;

export const InvitationSchema = Schema.Struct({
  id: Schema.String,
  organizationId: Schema.String,
  email: Schema.String,
  role: Schema.NullOr(Schema.String),
  teamId: Schema.NullOr(Schema.String),
  status: Schema.String,
  expiresAt: Schema.DateFromString,
  createdAt: Schema.DateFromString,
  inviterId: Schema.String,
});
export type InvitationRecord = typeof InvitationSchema.Type;

export const OrganizationSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
});

export const OrganizationListQuery = defineListQuery({
  name: "organization.organizations",
  defaultSort: { field: "name", order: "asc" },
  sortable: ["name", "id"],
  filters: {
    name: Filter.text(),
    role: Filter.text(),
  },
});

export const OrganizationPageSchema =
  OrganizationListQuery.PageSchema(OrganizationSummary);

export const MemberListQuery = defineListQuery({
  name: "organization.members",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "role", "id"],
  filters: {
    role: Filter.text(),
    userId: Filter.text(),
  },
});

export const MemberPageSchema = MemberListQuery.PageSchema(MemberSchema);

export const OrganizationErrors = AppHttpErrors;
