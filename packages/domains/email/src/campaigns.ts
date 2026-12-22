import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { CampaignListQuery, type CampaignRecord } from "./api";
import {
  isLifecycleCampaignId,
  lifecycleCampaignId,
  lifecycleCampaigns,
} from "./lifecycle";
import { campaigns } from "./schema";
import { enrollments } from "./schema.internal";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _campaignDtoParity: CheckDtoParity<
  CampaignRecord,
  typeof campaigns.$inferSelect
> = [true, true];
void _campaignDtoParity;

const CampaignTableQuery = defineTableListQuery(campaigns, {
  name: CampaignListQuery.name,
  id: campaigns.id,
  defaultSort: CampaignListQuery.defaultSort,
  sortable: {
    createdAt: campaigns.createdAt,
    name: campaigns.name,
    trigger: campaigns.trigger,
    id: campaigns.id,
  },
  filters: {
    name: { column: campaigns.name, filter: Filter.text() },
    trigger: { column: campaigns.trigger, filter: Filter.text() },
  },
});

export class Campaigns extends Context.Service<Campaigns>()(
  "@domains/email/campaigns",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      /** One enrollment per campaign and recipient; replays and re-triggers are no-ops. */
      const enrollOnce = (campaignId: string, email: string, delayMs: number) =>
        attempt(() =>
          db
            .insert(enrollments)
            .values({
              // The prefix carries into email_sends ids, which identify lifecycle sends.
              id: isLifecycleCampaignId(campaignId)
                ? lifecycleCampaignId(crypto.randomUUID())
                : crypto.randomUUID(),
              tenantId,
              campaignId,
              recipient: email.toLowerCase(),
              nextStepAt: Date.now() + delayMs,
            })
            .onConflictDoNothing()
            .returning({ id: enrollments.id }),
        ).pipe(Effect.map((rows) => rows.length));
      /** End one campaign, or every campaign without an id, together with what it still has to send. */
      const stop = (id?: string) => {
        const now = Date.now();
        return attempt(() =>
          db.batch([
            db
              .update(campaigns)
              .set({ cancelledAt: now })
              .where(
                and(
                  eq(campaigns.tenantId, tenantId),
                  id === undefined ? undefined : eq(campaigns.id, id),
                  isNull(campaigns.cancelledAt),
                ),
              ),
            db
              .update(enrollments)
              .set({ completedAt: now })
              .where(
                and(
                  eq(enrollments.tenantId, tenantId),
                  id === undefined ? undefined : eq(enrollments.campaignId, id),
                  isNull(enrollments.completedAt),
                ),
              ),
          ]),
        );
      };
      return {
        list: () =>
          attempt(() =>
            db.select().from(campaigns).where(eq(campaigns.tenantId, tenantId)),
          ),
        listPage: (
          input: ListQueryInput<typeof CampaignListQuery> = {},
        ) =>
          runListQuery(db, campaigns, CampaignTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(campaigns.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        create: (input: {
          name: string;
          trigger: string;
          steps: readonly { delayMs: number; subject: string; body: string }[];
        }) =>
          attempt(() =>
            db
              .insert(campaigns)
              .values({
                id: crypto.randomUUID(),
                tenantId,
                ...input,
                steps: [...input.steps],
                createdAt: Date.now(),
              })
              .returning(),
          ).pipe(
            Effect.flatMap((rows) =>
              required(rows[0], "Campaign was not created."),
            ),
          ),
        enroll: (id: string, email: string) =>
          Effect.gen(function* () {
            const rows = yield* attempt(() =>
              db
                .select()
                .from(campaigns)
                .where(
                  and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, id)),
                ),
            );
            const row = yield* required(rows[0], "Campaign not found.");
            if (row.cancelledAt !== null)
              return yield* failure("conflict", "Campaign is cancelled.");
            const step = yield* required(
              row.steps[0],
              "Campaign has no steps.",
            );
            yield* enrollOnce(id, email, step.delayMs);
            return { ok: true };
          }),
        enrollForTrigger: (
          trigger: string,
          recipients: readonly { readonly email: string }[],
        ) =>
          Effect.gen(function* () {
            const matching = yield* attempt(() =>
              db
                .select()
                .from(campaigns)
                .where(
                  and(
                    eq(campaigns.tenantId, tenantId),
                    eq(campaigns.trigger, trigger),
                    isNull(campaigns.cancelledAt),
                  ),
                )
                .limit(20),
            );
            let enrolled = 0;
            for (const campaign of matching) {
              const firstStep = campaign.steps[0];
              if (!firstStep) continue;
              for (const recipient of recipients.slice(0, 100)) {
                enrolled += yield* enrollOnce(
                  campaign.id,
                  recipient.email,
                  firstStep.delayMs,
                );
              }
            }
            return enrolled;
          }),
        /** Apply one domain event to the code-defined lifecycle campaigns: exits first, then enrollments. */
        applyLifecycleEvent: (
          eventType: string,
          owners: readonly { readonly email: string }[],
        ) =>
          Effect.gen(function* () {
            const exits = lifecycleCampaigns
              .filter((campaign) => campaign.cancelOn.includes(eventType))
              .map((campaign) => lifecycleCampaignId(campaign.slug));
            if (exits.length > 0)
              yield* attempt(() =>
                db
                  .update(enrollments)
                  .set({ completedAt: Date.now() })
                  .where(
                    and(
                      eq(enrollments.tenantId, tenantId),
                      inArray(enrollments.campaignId, exits),
                      isNull(enrollments.completedAt),
                    ),
                  ),
              );
            let enrolled = 0;
            for (const campaign of lifecycleCampaigns) {
              const firstStep = campaign.steps[0];
              if (campaign.trigger !== eventType || !firstStep) continue;
              for (const owner of owners)
                enrolled += yield* enrollOnce(
                  lifecycleCampaignId(campaign.slug),
                  owner.email,
                  firstStep.delayMs,
                );
            }
            return enrolled;
          }),
        cancel: (id: string) => stop(id).pipe(Effect.as({ ok: true })),
        cancelAll: () => stop().pipe(Effect.asVoid),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
