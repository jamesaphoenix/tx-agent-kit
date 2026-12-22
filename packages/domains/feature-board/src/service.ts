import { auditLog, auditRow } from "@domains/audit";
import { eventRow, insertEventQuery } from "@domains/outbox";
import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { runListQuery } from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { FeatureListQuery, type CreateFeature } from "./api";
import { features, votes } from "./schema";

export class FeatureBoard extends Context.Service<FeatureBoard>()(
  "@domains/feature-board/service/FeatureBoard",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      const find = (id: string) =>
        attempt(() =>
          db
            .select()
            .from(features)
            .where(and(eq(features.tenantId, tenantId), eq(features.id, id)))
            .limit(1),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Feature not found")),
        );
      return {
        listPage: (
          input: ListQueryInput<typeof FeatureListQuery> = {},
        ) =>
          runListQuery(db, features, FeatureListQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(features.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        /** Every voter, without a limit, so nobody misses news about the feature. */
        voters: (featureId: string) =>
          attempt(() =>
            db
              .select({ userId: votes.userId })
              .from(votes)
              .where(
                and(
                  eq(votes.tenantId, tenantId),
                  eq(votes.featureId, featureId),
                ),
              ),
          ),
        create: (userId: string, input: typeof CreateFeature.Type) =>
          Effect.gen(function* () {
            const row = {
              ...input,
              id: crypto.randomUUID(),
              tenantId,
              userId,
              createdAt: Date.now(),
            };
            const event = yield* eventRow(tenantId, "feature.created", {
              featureId: row.id,
              userId,
            });
            yield* attempt(() =>
              db.batch([
                db.insert(features).values(row),
                insertEventQuery(db, event),
                db
                  .insert(auditLog)
                  .values(
                    auditRow(tenantId, userId, "feature.created", row.id),
                  ),
              ]),
            );
            return { feature: yield* find(row.id), eventId: event.id };
          }),
        vote: (userId: string, featureId: string) =>
          Effect.gen(function* () {
            yield* find(featureId);
            yield* attempt(() =>
              db
                .insert(votes)
                .values({
                  id: crypto.randomUUID(),
                  tenantId,
                  userId,
                  featureId,
                  createdAt: Date.now(),
                })
                .onConflictDoNothing(),
            );
            return { ok: true as const };
          }),
        setStatus: (
          userId: string,
          id: string,
          status: (typeof features.$inferSelect)["status"],
        ) =>
          Effect.gen(function* () {
            const previous = yield* find(id);
            const event = yield* eventRow(tenantId, "feature.status_changed", {
              featureId: id,
              fromStatus: previous.status,
              toStatus: status,
              userId,
            });
            yield* attempt(() =>
              db.batch([
                db
                  .update(features)
                  .set({ status })
                  .where(
                    and(eq(features.tenantId, tenantId), eq(features.id, id)),
                  ),
                insertEventQuery(db, event),
                db
                  .insert(auditLog)
                  .values(
                    auditRow(tenantId, userId, "feature.status_changed", id),
                  ),
              ]),
            );
            return { feature: yield* find(id), eventId: event.id };
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
