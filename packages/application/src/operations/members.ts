import { MemberListQuery, Organizations } from "@tx-agent-kit/organization";
import { attempt } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import {
  ID,
  Invite,
  Member,
  Ok,
  Resource,
  Role,
  signedIn,
  TenantList,
  toListQueryInput,
  workspace,
} from "./shared";

export const membersOperations = {
  listMembers: op(
    "listMembers",
    "members list",
    "GET",
    "/api/organizations/:tenantId/members",
    TenantList,
    Schema.Array(Member),
    (c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          toListQueryInput(i, MemberListQuery).pipe(
            Effect.flatMap((query) => s.membersPage(i.tenantId, query)),
            Effect.map((page) => [...page.items]),
          ),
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
  updateMember: op(
    "updateMember",
    "members role",
    "PATCH",
    "/api/organizations/:tenantId/members/:id",
    Schema.Struct({ tenantId: ID, id: ID, role: Role }),
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* attempt(() =>
          c.auth.api.updateMemberRole({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, memberId: i.id, role: i.role },
          }),
        );
        return { ok: true };
      }),
    ),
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
  removeMember: op(
    "removeMember",
    "members remove",
    "DELETE",
    "/api/organizations/:tenantId/members/:id",
    Resource,
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* attempt(() =>
          c.auth.api.removeMember({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, memberIdOrEmail: i.id },
          }),
        );
        return { ok: true };
      }),
    ),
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
  createInvitation: op(
    "createInvitation",
    "members invite",
    "POST",
    "/api/organizations/:tenantId/invitations",
    Schema.Struct({
      tenantId: ID,
      email: Schema.String.pipe(
        Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
      ),
      role: Role.pipe(
        Schema.withDecodingDefaultType(Effect.succeed("member" as const)),
      ),
      workspaceId: Schema.optional(ID),
      resend: Schema.optional(Schema.Boolean),
    }),
    Invite,
    signedIn((c, i) =>
      Effect.gen(function* () {
        if (i.workspaceId) yield* workspace(c, i.tenantId, i.workspaceId);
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
};
