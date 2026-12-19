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
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { CampaignListQuery, type CampaignRecord } from "./api";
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
  "@tx-agent-kit/email/campaigns",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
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
            const step = yield* required(
              row.steps[0],
              "Campaign has no steps.",
            );
            yield* attempt(() =>
              db
                .insert(enrollments)
                .values({
                  id: crypto.randomUUID(),
                  tenantId,
                  campaignId: id,
                  recipient: email.toLowerCase(),
                  nextStepAt: Date.now() + step.delayMs,
                })
                .onConflictDoNothing(),
            );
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
                  ),
                )
                .limit(20),
            );
            let enrolled = 0;
            for (const campaign of matching) {
              const firstStep = campaign.steps[0];
              if (!firstStep) continue;
              for (const recipient of recipients.slice(0, 100)) {
                const rows = yield* attempt(() =>
                  db
                    .insert(enrollments)
                    .values({
                      id: crypto.randomUUID(),
                      tenantId,
                      campaignId: campaign.id,
                      recipient: recipient.email.toLowerCase(),
                      nextStepAt: Date.now() + firstStep.delayMs,
                    })
                    .onConflictDoNothing()
                    .returning({ id: enrollments.id }),
                );
                enrolled += rows.length;
              }
            }
            return enrolled;
          }),
        cancel: (id: string) =>
          attempt(() =>
            db
              .update(enrollments)
              .set({ completedAt: Date.now() })
              .where(
                and(
                  eq(enrollments.tenantId, tenantId),
                  eq(enrollments.campaignId, id),
                ),
              ),
          ).pipe(Effect.as({ ok: true })),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
