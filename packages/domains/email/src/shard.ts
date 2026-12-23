// Queries across every tenant in one database, for the delivery and campaign jobs.
// Tenant code uses Email and Campaigns.
import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  lt,
  lte,
  sql,
} from "drizzle-orm";
import { campaigns, emailPreferences, emailSends } from "./schema";
import { enrollments } from "./schema.internal";

type SendKey = Pick<typeof emailSends.$inferSelect, "id" | "tenantId">;
type EnrollmentKey = Pick<
  typeof enrollments.$inferSelect,
  "id" | "tenantId" | "step"
>;

/** The oldest unsent emails, for one tenant or the whole database. */
export const pendingSends = (database: DatabaseBinding, tenantId?: string) =>
  attempt(() =>
    connect(database)
      .select()
      .from(emailSends)
      .where(
        and(
          eq(emailSends.status, "pending"),
          tenantId === undefined
            ? undefined
            : eq(emailSends.tenantId, tenantId),
        ),
      )
      .orderBy(emailSends.createdAt, emailSends.id)
      .limit(50),
  );

/** Records what happened to a pending send. */
export const settleSend = (
  database: DatabaseBinding,
  send: SendKey,
  outcome:
    | { readonly status: "suppressed" | "expired" | "failed" }
    | {
        readonly status: "sent";
        readonly providerId: string;
        readonly sentAt: number;
      },
) =>
  attempt(() =>
    connect(database)
      .update(emailSends)
      .set(outcome)
      .where(
        and(
          eq(emailSends.id, send.id),
          eq(emailSends.tenantId, send.tenantId),
          eq(emailSends.status, "pending"),
        ),
      ),
  );

export const recipientPreference = (
  database: DatabaseBinding,
  tenantId: string,
  recipient: string,
) =>
  attempt(() =>
    connect(database)
      .select({
        token: emailPreferences.token,
        unsubscribedAt: emailPreferences.unsubscribedAt,
      })
      .from(emailPreferences)
      .where(
        and(
          eq(emailPreferences.tenantId, tenantId),
          eq(emailPreferences.recipient, recipient),
        ),
      )
      .limit(1)
      .then((rows) => rows.at(0)),
  );

/** Every campaign email needs a working opt-out, so create the recipient's token before queueing. */
export const ensureUnsubscribeToken = (
  database: DatabaseBinding,
  tenantId: string,
  recipient: string,
) =>
  attempt(() =>
    connect(database)
      .insert(emailPreferences)
      .values({
        id: crypto.randomUUID(),
        tenantId,
        recipient,
        token: crypto.randomUUID(),
      })
      .onConflictDoNothing(),
  );

/** Open enrollments whose next step is due. Lifecycle campaigns live in code, so `steps` is null. */
export const dueEnrollments = (database: DatabaseBinding, now: number) =>
  attempt(() =>
    connect(database)
      .select({
        id: enrollments.id,
        tenantId: enrollments.tenantId,
        campaignId: enrollments.campaignId,
        recipient: enrollments.recipient,
        step: enrollments.step,
        steps: campaigns.steps,
      })
      .from(enrollments)
      .leftJoin(
        campaigns,
        and(
          eq(campaigns.id, enrollments.campaignId),
          eq(campaigns.tenantId, enrollments.tenantId),
        ),
      )
      .where(
        and(
          isNull(enrollments.completedAt),
          isNull(campaigns.cancelledAt),
          lte(enrollments.nextStepAt, now),
        ),
      )
      .orderBy(enrollments.nextStepAt, enrollments.id)
      .limit(50),
  );
export type DueEnrollment = Pick<
  typeof enrollments.$inferSelect,
  "id" | "tenantId" | "campaignId" | "recipient" | "step"
> & { readonly steps: (typeof campaigns.$inferSelect)["steps"] | null };

const openAtStep = (row: EnrollmentKey) =>
  and(
    eq(enrollments.id, row.id),
    eq(enrollments.tenantId, row.tenantId),
    eq(enrollments.step, row.step),
    isNull(enrollments.completedAt),
  );

export const finishEnrollment = (
  database: DatabaseBinding,
  row: EnrollmentKey,
  now: number,
) =>
  attempt(() =>
    connect(database)
      .update(enrollments)
      .set({ completedAt: now })
      .where(openAtStep(row)),
  );

export const postponeEnrollment = (
  database: DatabaseBinding,
  row: EnrollmentKey,
  nextStepAt: number,
) =>
  attempt(() =>
    connect(database)
      .update(enrollments)
      .set({ nextStepAt })
      .where(openAtStep(row)),
  );

/** When this recipient last got a lifecycle email, if that was after `since`. */
export const lastLifecycleSendAt = (
  database: DatabaseBinding,
  tenantId: string,
  recipient: string,
  since: number,
) =>
  attempt(() =>
    connect(database)
      .select({ createdAt: emailSends.createdAt })
      .from(emailSends)
      .where(
        and(
          eq(emailSends.tenantId, tenantId),
          eq(emailSends.recipient, recipient),
          like(emailSends.id, "lifecycle:%"),
          gt(emailSends.createdAt, since),
        ),
      )
      .orderBy(desc(emailSends.createdAt))
      .limit(1)
      .then((rows) => rows.at(0)?.createdAt),
  );

/**
 * Queues the due step's email and moves the enrollment on, in one batch. Both only apply while the
 * enrollment is still open at that step, so a cancellation or a second sweep queues nothing.
 */
export const queueEnrollmentStep = (
  database: DatabaseBinding,
  row: EnrollmentKey,
  email: { readonly subject: string; readonly body: string },
  now: number,
  nextDelayMs: number | undefined,
) => {
  const db = connect(database);
  return attempt(() =>
    db.batch([
      db
        .insert(emailSends)
        .select(
          db
            .select({
              id: sql<string>`${`${row.id}:${row.step}`}`.as("id"),
              tenantId: enrollments.tenantId,
              recipient: enrollments.recipient,
              subject: sql<string>`${email.subject}`.as("subject"),
              body: sql<string>`${email.body}`.as("body"),
              status: sql<"pending">`'pending'`.as("status"),
              providerId: sql<null>`NULL`.as("provider_id"),
              createdAt: sql<number>`${now}`.as("created_at"),
              sentAt: sql<null>`NULL`.as("sent_at"),
            })
            .from(enrollments)
            .where(openAtStep(row)),
        )
        .onConflictDoNothing(),
      db
        .update(enrollments)
        .set({
          step: row.step + 1,
          nextStepAt: now + (nextDelayMs ?? 0),
          completedAt: nextDelayMs === undefined ? now : null,
        })
        .where(openAtStep(row)),
    ]),
  );
};

const finished = emailSends.status.enumValues.filter(
  (status) => status !== "pending",
);

/** Deletes finished sends created before `before`. Pending ones are kept. */
export const pruneSendsQuery = (
  db: ReturnType<typeof connect>,
  before: number,
) =>
  db
    .delete(emailSends)
    .where(
      and(
        inArray(emailSends.status, finished),
        lt(emailSends.createdAt, before),
      ),
    );
