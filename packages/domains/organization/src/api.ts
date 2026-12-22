import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { invitation, member, organization, team } from "./schema";

export const OrganizationSchema = publicRecord(
  createSelectSchema(organization),
  {
    public: ["id", "name", "slug", "logo", "createdAt", "metadata"],
    private: [],
  },
);

export const TeamSchema = publicRecord(createSelectSchema(team), {
  public: [
    "id",
    "name",
    "memberCount",
    "organizationId",
    "createdAt",
    "updatedAt",
  ],
  private: [],
});

export const MemberSchema = publicRecord(createSelectSchema(member), {
  public: ["id", "organizationId", "userId", "role", "createdAt"],
  private: [],
});

export const InvitationSchema = publicRecord(createSelectSchema(invitation), {
  public: [
    "id",
    "organizationId",
    "email",
    "role",
    "teamId",
    "status",
    "expiresAt",
    "createdAt",
    "inviterId",
  ],
  private: [],
});

export const OrganizationSummary = Schema.Struct({
  id: OrganizationSchema.fields.id,
  name: OrganizationSchema.fields.name,
  role: MemberSchema.fields.role,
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

export const MemberListQuery = defineListQuery({
  name: "organization.members",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "role", "id"],
  filters: {
    role: Filter.text(),
    userId: Filter.text(),
  },
});

export const OrganizationErrors = AppHttpErrors;
