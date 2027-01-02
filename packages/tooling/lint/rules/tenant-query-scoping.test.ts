import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./tenant-query-scoping.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
// Uses real domain `feature-board` whose src/schema.ts declares `features` and `votes` via tenantTable(...)
const featureService = resolve(root, "packages/domains/feature-board/src/service.ts");
const featureShard = resolve(root, "packages/domains/feature-board/src/shard.ts");

new RuleTester({ cwd: root }).run("tenant-query-scoping", rule, {
  valid: [
    // Select, update, delete, and runListQuery with explicit tenantId filter
    {
      filename: featureService,
      code: `
        import { features } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantId, tenantClient: db } = yield* Database;
          const rows = db.select().from(features).where(and(eq(features.tenantId, tenantId), eq(features.id, "1")));
          const upd = db.update(features).set({ status: "done" }).where(eq(features.tenantId, tenantId));
          const del = db.delete(features).where(eq(features.tenantId, tenantId));
          const page = runListQuery(db, Query, input, { table: features, where: eq(features.tenantId, tenantId) });
          return { rows, upd, del, page };
        });
      `,
    },
    // runListQueryFrom handles where at the outer call
    {
      filename: featureService,
      code: `
        import { features } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantId, tenantClient: db } = yield* Database;
          return runListQueryFrom(db, Query, input, {
            columns: cols,
            where: eq(features.tenantId, tenantId),
            from: () => db.select().from(features),
          });
        });
      `,
    },
    // Cross-tenant shard sweep files without `yield* Database` are exempt
    {
      filename: featureShard,
      code: `
        import { features } from "./schema";
        export const sweep = (db: { select: () => { from: (t: object) => object } }) =>
          db.select().from(features);
      `,
    },
  ],
  invalid: [
    // Missing .where(...) on tenantTable select
    {
      filename: featureService,
      code: `
        import { features } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantClient: db } = yield* Database;
          return db.select().from(features);
        });
      `,
      errors: [{ messageId: "missingTenantScope" }],
    },
    // .where(...) without tenantId on tenantTable update
    {
      filename: featureService,
      code: `
        import { features } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantClient: db } = yield* Database;
          return db.update(features).set({ status: "done" }).where(eq(features.id, "1"));
        });
      `,
      errors: [{ messageId: "missingTenantScope" }],
    },
    // .where(...) without tenantId on tenantTable delete
    {
      filename: featureService,
      code: `
        import { votes } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantClient: db } = yield* Database;
          return db.delete(votes).where(eq(votes.id, "1"));
        });
      `,
      errors: [{ messageId: "missingTenantScope" }],
    },
    // runListQuery on tenantTable with undefined where
    {
      filename: featureService,
      code: `
        import { features } from "./schema";
        export const svc = Effect.gen(function* () {
          const { tenantClient: db } = yield* Database;
          return runListQuery(db, Query, input, { table: features, where: undefined });
        });
      `,
      errors: [{ messageId: "missingTenantScope" }],
    },
  ],
});
