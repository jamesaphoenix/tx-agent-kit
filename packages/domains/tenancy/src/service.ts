import type { DatabaseBinding, DomainError } from "@tx-agent-kit/runtime";
import { attempt, connect, failure } from "@tx-agent-kit/runtime";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { tenantLocations } from "./schema.internal";

export type TenantPlacement = Pick<
  typeof tenantLocations.$inferSelect,
  "tenantId" | "databaseId"
>;

export class Tenancy extends Context.Service<
  Tenancy,
  {
    has: (tenantId: string) => Effect.Effect<boolean, DomainError>;
    resolve: (tenantId: string) => Effect.Effect<
      {
        placement: TenantPlacement;
        database: DatabaseBinding;
      },
      DomainError
    >;
    place: (
      tenantId: string,
      databaseId: string,
    ) => Effect.Effect<void, DomainError>;
  }
>()("@domains/tenancy/service/Tenancy") {
  static live(
    control: DatabaseBinding,
    shards: Readonly<Record<string, DatabaseBinding>>,
  ) {
    const db = connect(control);
    const find = (tenantId: string) =>
      attempt(() =>
        db
          .select()
          .from(tenantLocations)
          .where(eq(tenantLocations.tenantId, tenantId))
          .limit(1),
      ).pipe(Effect.map(([row]) => row));
    return Layer.succeed(
      this,
      this.of({
        has: (tenantId) => find(tenantId).pipe(Effect.map((row) => row !== undefined)),
        resolve: (tenantId) =>
          Effect.gen(function* () {
            const row = yield* find(tenantId);
            if (!row || row.state !== "active")
              return yield* failure(
                  "unavailable",
                  "Tenant placement is missing or inactive",
                );
            const database = shards[row.databaseId];
            if (!database)
              return yield* failure("unavailable", "Tenant shard is not bound");
            return {
              placement: { tenantId, databaseId: row.databaseId },
              database,
            };
          }),
        place: (tenantId, databaseId) =>
          Effect.gen(function* () {
            if (!shards[databaseId])
              return yield* failure("invalid", "Unknown shard");
            // Existing assignments never change when capacity is added. Relocation requires the migration runbook.
            yield* attempt(() =>
              db
                .insert(tenantLocations)
                .values({ tenantId, databaseId, createdAt: Date.now() })
                .onConflictDoNothing(),
            );
          }),
      }),
    );
  }
}
