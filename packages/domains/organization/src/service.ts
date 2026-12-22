import { user } from "@domains/auth";
import {
  ControlDatabase,
  attempt,
  authDatabaseProvider,
  failure,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQueryFrom,
} from "@tx-agent-kit/query/drizzle";
import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  MemberListQuery,
  OrganizationListQuery,
  type InvitationRecord,
  type MemberRecord,
  type OrganizationRecord,
  type TeamMemberPublic,
  type TeamRecord,
} from "./api";
import { invitation, member, organization, team, teamMember } from "./schema";

type CheckDtoParity<
  Dto,
  Row extends Dto,
  Omitted extends keyof Row = never,
> = [
  Exclude<keyof Row, Omitted> extends keyof Dto ? true : never,
  keyof Dto extends Exclude<keyof Row, Omitted> ? true : never,
];
const _organizationDtoParity: [
  CheckDtoParity<OrganizationRecord, typeof organization.$inferSelect>,
  CheckDtoParity<TeamRecord, typeof team.$inferSelect>,
  CheckDtoParity<
    TeamMemberPublic,
    typeof teamMember.$inferSelect,
    "membershipKey"
  >,
  CheckDtoParity<MemberRecord, typeof member.$inferSelect>,
  CheckDtoParity<InvitationRecord, typeof invitation.$inferSelect>,
] = [
  [true, true],
  [true, true],
  [true, true],
  [true, true],
  [true, true],
];
void _organizationDtoParity;

const OrganizationTableQuery = defineTableListQuery(organization, {
  name: OrganizationListQuery.name,
  id: organization.id,
  defaultSort: OrganizationListQuery.defaultSort,
  sortable: {
    name: organization.name,
    id: organization.id,
  },
  filters: {
    name: { column: organization.name, filter: Filter.text() },
    role: { column: member.role, filter: Filter.text() },
  },
});

const MemberTableQuery = defineTableListQuery(member, {
  name: MemberListQuery.name,
  id: member.id,
  defaultSort: MemberListQuery.defaultSort,
  sortable: {
    createdAt: member.createdAt,
    role: member.role,
    id: member.id,
  },
  filters: {
    role: { column: member.role, filter: Filter.text() },
    userId: { column: member.userId, filter: Filter.text() },
  },
});

const hasRole = (roles: string, target: string) =>
  roles
    .split(",")
    .map((role) => role.trim())
    .includes(target);

/** `hasRole` for a WHERE clause. */
const holdsRole = (target: string) =>
  sql`(',' || replace(${member.role}, ' ', '') || ',') LIKE ${`%,${target},%`}`;

export class Organizations extends Context.Service<Organizations>()(
  "@domains/organization/service/Organizations",
  {
    make: Effect.gen(function* () {
      const { client: db } = yield* ControlDatabase;
      const membersWithUsers = () =>
        db
          .select({
            id: member.id,
            organizationId: member.organizationId,
            userId: member.userId,
            role: member.role,
            createdAt: member.createdAt,
            name: user.name,
            email: user.email,
          })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId));
      return {
        transferOwnership: (
          userId: string,
          tenantId: string,
          targetId: string,
        ) =>
          Effect.gen(function* () {
            const [self] = yield* attempt(() =>
              db
                .select()
                .from(member)
                .where(
                  and(
                    eq(member.organizationId, tenantId),
                    eq(member.userId, userId),
                  ),
                ),
            );
            const [target] = yield* attempt(() =>
              db
                .select()
                .from(member)
                .where(
                  and(
                    eq(member.organizationId, tenantId),
                    eq(member.id, targetId),
                  ),
                ),
            );
            if (!self || !hasRole(self.role, "owner") || !target || target.id === self.id)
              return yield* failure("forbidden", "An owner must choose another member.");
            yield* attempt(() =>
              db.batch([
                db
                  .update(member)
                  .set({ role: "owner" })
                  .where(
                    and(
                      eq(member.id, target.id),
                      eq(member.organizationId, tenantId),
                      sql`EXISTS (SELECT 1 FROM member m_self WHERE m_self.id = ${self.id} AND m_self.organization_id = ${tenantId} AND (',' || replace(m_self.role, ' ', '') || ',') LIKE '%,owner,%')`,
                    ),
                  ),
                db
                  .update(member)
                  .set({ role: "admin" })
                  .where(
                    and(
                      eq(member.id, self.id),
                      eq(member.organizationId, tenantId),
                      sql`EXISTS (SELECT 1 FROM member m_target WHERE m_target.id = ${target.id} AND m_target.organization_id = ${tenantId} AND (',' || replace(m_target.role, ' ', '') || ',') LIKE '%,owner,%')`,
                    ),
                  ),
              ]),
            );
            const [updatedTarget] = yield* attempt(() =>
              db
                .select({ role: member.role })
                .from(member)
                .where(
                  and(
                    eq(member.organizationId, tenantId),
                    eq(member.id, target.id),
                  ),
                )
                .limit(1),
            );
            if (!updatedTarget || !hasRole(updatedTarget.role, "owner"))
              return yield* failure(
                "conflict",
                "Organization ownership changed concurrently.",
              );
            return { ok: true };
          }),
        list: (userId: string) =>
          attempt(() =>
            db
              .select({
                id: organization.id,
                name: organization.name,
                role: member.role,
              })
              .from(member)
              .innerJoin(
                organization,
                eq(member.organizationId, organization.id),
              )
              .where(eq(member.userId, userId)),
          ),
        listPage: (
          userId: string,
          input: ListQueryInput<typeof OrganizationListQuery> = {},
        ) =>
          runListQueryFrom(db, organization, OrganizationTableQuery, input, {
            scopeKey: `user:${userId}`,
            where: [eq(member.userId, userId)],
            dialect: authDatabaseProvider,
            from: () =>
              db
                .select({
                  id: organization.id,
                  name: organization.name,
                  role: member.role,
                })
                .from(member)
                .innerJoin(
                  organization,
                  eq(member.organizationId, organization.id),
                ),
            countFrom: () =>
              db
                .select({ count: sql<number>`count(*)`.mapWith(Number) })
                .from(member)
                .innerJoin(
                  organization,
                  eq(member.organizationId, organization.id),
                ),
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        membersPage: (
          tenantId: string,
          input: ListQueryInput<typeof MemberListQuery> = {},
        ) =>
          runListQueryFrom(db, member, MemberTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(member.organizationId, tenantId)],
            dialect: authDatabaseProvider,
            from: () =>
              db
                .select({
                  id: member.id,
                  organizationId: member.organizationId,
                  userId: member.userId,
                  role: member.role,
                  createdAt: member.createdAt,
                  name: user.name,
                  email: user.email,
                })
                .from(member)
                .innerJoin(user, eq(user.id, member.userId)),
            countFrom: () =>
              db
                .select({ count: sql<number>`count(*)`.mapWith(Number) })
                .from(member)
                .innerJoin(user, eq(user.id, member.userId)),
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        listAllOrganizations: (limit = 100) =>
          attempt(() => db.select().from(organization).limit(limit)),
        listMembers: (tenantId: string) =>
          attempt(() =>
            db.select().from(member).where(eq(member.organizationId, tenantId)),
          ),
        listMembersWithUsers: (tenantId: string, limit?: number) =>
          attempt(() => {
            const query = membersWithUsers().where(
              eq(member.organizationId, tenantId),
            );
            return limit !== undefined ? query.limit(limit) : query;
          }),
        /** Every owner and administrator, without a limit, so nobody who must know is left out. */
        listAdministratorsWithUsers: (tenantId: string) =>
          attempt(() =>
            membersWithUsers().where(
              and(
                eq(member.organizationId, tenantId),
                or(holdsRole("owner"), holdsRole("admin")),
              ),
            ),
          ),
        listInvitations: (tenantId: string) =>
          attempt(() =>
            db
              .select()
              .from(invitation)
              .where(eq(invitation.organizationId, tenantId)),
          ),
        findInvitation: (tenantId: string, id: string) =>
          attempt(() =>
            db
              .select()
              .from(invitation)
              .where(
                and(
                  eq(invitation.organizationId, tenantId),
                  eq(invitation.id, id),
                ),
              )
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        listTeams: (tenantId: string, userId?: string, isAdmin = true) =>
          attempt(() =>
            isAdmin || !userId
              ? db.select().from(team).where(eq(team.organizationId, tenantId))
              : db
                  .select({
                    id: team.id,
                    name: team.name,
                    memberCount: team.memberCount,
                    organizationId: team.organizationId,
                    createdAt: team.createdAt,
                    updatedAt: team.updatedAt,
                  })
                  .from(team)
                  .innerJoin(teamMember, eq(teamMember.teamId, team.id))
                  .where(
                    and(
                      eq(team.organizationId, tenantId),
                      eq(teamMember.userId, userId),
                    ),
                  ),
          ),
        findTeam: (tenantId: string, id: string) =>
          attempt(() =>
            db
              .select()
              .from(team)
              .where(and(eq(team.organizationId, tenantId), eq(team.id, id)))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        findTeamMember: (teamId: string, userId: string) =>
          attempt(() =>
            db
              .select()
              .from(teamMember)
              .where(
                and(
                  eq(teamMember.teamId, teamId),
                  eq(teamMember.userId, userId),
                ),
              )
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        listTeamMembersWithUsers: (tenantId: string, teamId: string) =>
          attempt(() =>
            db
              .select({
                id: member.id,
                organizationId: member.organizationId,
                userId: member.userId,
                role: member.role,
                createdAt: member.createdAt,
                name: user.name,
                email: user.email,
              })
              .from(teamMember)
              .innerJoin(
                team,
                and(
                  eq(team.id, teamMember.teamId),
                  eq(team.organizationId, tenantId),
                ),
              )
              .innerJoin(
                member,
                and(
                  eq(member.userId, teamMember.userId),
                  eq(member.organizationId, tenantId),
                ),
              )
              .innerJoin(user, eq(user.id, member.userId))
              .where(eq(teamMember.teamId, teamId)),
          ),
        deleteAsOwner: (
          organizationId: string,
          userId: string,
          extraGuard?: SQL,
        ) =>
          attempt(() =>
            db
              .delete(organization)
              .where(
                and(
                  eq(organization.id, organizationId),
                  sql`EXISTS (SELECT 1 FROM member WHERE organization_id = ${organizationId} AND user_id = ${userId} AND (',' || replace(role, ' ', '') || ',') LIKE '%,owner,%')`,
                  ...(extraGuard ? [extraGuard] : []),
                ),
              )
              .returning({ id: organization.id }),
          ),
        authorize: (userId: string, tenantId: string, admin = false) =>
          Effect.gen(function* () {
            const [row] = yield* attempt(() =>
              db
                .select()
                .from(member)
                .where(
                  and(
                    eq(member.userId, userId),
                    eq(member.organizationId, tenantId),
                  ),
                )
                .limit(1),
            );
            if (
              !row ||
              (admin &&
                !(hasRole(row.role, "owner") || hasRole(row.role, "admin")))
            )
              return yield* failure(
                  "forbidden",
                  "Organization membership or role required",
                );
            return row;
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
