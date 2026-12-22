import { beforeEach, describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  integer as sqliteInteger,
  sqliteTable,
  text as sqliteText,
} from "drizzle-orm/sqlite-core";
import {
  FactoryError,
  makeTableFactory,
  nextTestId,
  nextTestUuid,
  resetFactorySequence,
  type DrizzleInsertDb,
} from "./index";
import {
  dropIsolatedTestSchema,
  isSafeTestSchemaName,
  makeIsolatedSchemaName,
  PostgresTestError,
  quotePgIdentifier,
  withTestSchemaUrl,
} from "./postgres";

const taskPriorityEnum = pgEnum("task_priority", ["low", "medium", "high"]);

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const tasksTable = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id").notNull(),
  organizationId: text("organization_id").notNull(),
  assigneeId: text("assignee_id"),
  parentTaskId: uuid("parent_task_id"),
  title: text("title").notNull(),
  contactEmail: text("contact_email").notNull(),
  slug: text("slug").notNull(),
  code: varchar("code", { length: 8 }).notNull(),
  status: text("status", { enum: ["open", "in_progress", "done"] })
    .notNull()
    .default("open"),
  priority: taskPriorityEnum("priority").notNull(),
  estimate: integer("estimate").notNull(),
  budgetCents: bigint("budget_cents", { mode: "number" }).notNull(),
  externalCounter: bigint("external_counter", { mode: "bigint" }).notNull(),
  archived: boolean("archived").notNull().default(false),
  metadata: jsonb("metadata").$type<{ readonly source?: string }>().notNull(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
  completedAt: timestamp("completed_at", { mode: "date", withTimezone: true }),
});

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const settingsTable = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const sqliteNotesTable = sqliteTable("notes", {
  id: sqliteText("id").primaryKey(),
  tenantId: sqliteText("tenant_id").notNull(),
  parentNoteId: sqliteText("parent_note_id"),
  body: sqliteText("body").notNull(),
  pinned: sqliteInteger("pinned", { mode: "boolean" }).notNull().default(false),
  createdAt: sqliteInteger("created_at", { mode: "timestamp_ms" }).notNull(),
});

describe("@tx-agent-kit/testing", () => {
  beforeEach(() => {
    resetFactorySequence();
  });

  describe("sequence helpers", () => {
    it("generates deterministic IDs and UUIDs after resetFactorySequence()", () => {
      expect(nextTestId("org")).toBe("org_000001");
      expect(nextTestId("org")).toBe("org_000002");
      resetFactorySequence();
      expect(nextTestId("org")).toBe("org_000001");
      expect(nextTestUuid(1)).toBe("00000000-0000-4000-8000-000000000001");
      expect(nextTestUuid(255)).toBe("00000000-0000-4000-8000-0000000000ff");
    });
  });

  describe("makeTableFactory", () => {
    it("synthesizes deterministic defaults, keeps nullable *Id columns null, and satisfies insertSchema", () => {
      const taskFactory = makeTableFactory<
        typeof tasksTable,
        "tenantId" | "organizationId"
      >(tasksTable, {
        defaults: (seq) => ({
          title: `Task #${seq}`,
          metadata: { source: "factory" },
        }),
      });

      const insertRow = taskFactory.buildInsert({
        tenantId: "tenant_1",
        organizationId: "org_1",
      });

      // Required FKs preserved
      expect(insertRow.tenantId).toBe("tenant_1");
      expect(insertRow.organizationId).toBe("org_1");

      // Nullable *Id and nullable timestamp columns MUST stay null by default
      expect(insertRow.assigneeId).toBeNull();
      expect(insertRow.parentTaskId).toBeNull();
      expect(insertRow.completedAt).toBeNull();

      // Column-aware synthesis & defaults
      expect(insertRow.id).toBe("00000000-0000-4000-8000-000000000001");
      expect(insertRow.title).toBe("Task #1");
      expect(insertRow.contactEmail).toBe("test-1@example.test");
      expect(insertRow.slug).toBe("tasks-1");
      expect(insertRow.code.length).toBeLessThanOrEqual(8);
      expect(insertRow.status).toBe("open");
      expect(insertRow.priority).toBe("low");
      expect(insertRow.estimate).toBe(1);
      expect(insertRow.budgetCents).toBe(1);
      expect(insertRow.externalCounter).toBe(1n);
      expect(insertRow.archived).toBe(false);
      expect(insertRow.metadata).toEqual({ source: "factory" });
      expect(insertRow.createdAt).toBeInstanceOf(Date);

      // Synthesized row validates against the Drizzle-derived Effect insertSchema
      const decoded = Schema.decodeUnknownSync(taskFactory.insertSchema)(
        insertRow,
      );
      expect(decoded.tenantId).toBe("tenant_1");
      expect(decoded.assigneeId).toBeNull();

      // Nullable *Id can still be explicitly overridden
      const assigned = taskFactory.buildRow({
        tenantId: "tenant_1",
        organizationId: "org_1",
        assigneeId: "user_99",
      });
      expect(assigned.assigneeId).toBe("user_99");
      expect(assigned.parentTaskId).toBeNull();
      expect(Schema.decodeUnknownSync(taskFactory.selectSchema)(assigned).id).toBe(
        assigned.id,
      );
    });

    it("rejects a built record that does not fit the table schema", () => {
      const taskFactory = makeTableFactory(tasksTable);
      // code is varchar(8): the override type allows any string, the column does not.
      const overrides = { code: "longer than eight" };
      expect(() => taskFactory.buildInsert(overrides)).toThrow();
      expect(() => taskFactory.buildRow(overrides)).toThrow();
      expect(() => taskFactory.buildMany(1, overrides)).toThrow();
    });

    it("supports tables with no required FKs and buildMany with static or per-index overrides", () => {
      const settingsFactory = makeTableFactory(settingsTable);
      const single = settingsFactory.buildInsert();
      expect(single.key).toBe("app_settings_key_000001");
      expect(single.value).toEqual({});
      expect(typeof single.updatedAt).toBe("number");
      expect(single.updatedAt).toBeGreaterThan(1_700_000_000_000);

      const batch = settingsFactory.buildMany(3, (index) => ({
        key: `setting_${index}`,
      }));
      expect(batch.map((r) => r.key)).toEqual([
        "setting_0",
        "setting_1",
        "setting_2",
      ]);
    });

    it("enforces TRequired at compile time via both generic arg and config.required", () => {
      const byGeneric = makeTableFactory<
        typeof tasksTable,
        "tenantId" | "organizationId"
      >(tasksTable);

      const byConfig = makeTableFactory(tasksTable, {
        required: ["tenantId", "organizationId"],
      });

      const validA = byGeneric.buildInsert({
        tenantId: "t1",
        organizationId: "o1",
      });
      const validB = byConfig.buildInsert({
        tenantId: "t1",
        organizationId: "o1",
      });
      expect(validA.tenantId).toBe("t1");
      expect(validB.organizationId).toBe("o1");

      // Compile-time checks: omitting required FKs MUST be a TypeScript error
      const _verifyCompileTimeChecks = (pgDb: NodePgDatabase) => {
        // @ts-expect-error -- missing required tenantId and organizationId
        void byGeneric.buildInsert();
        // @ts-expect-error -- missing required organizationId
        void byGeneric.buildInsert({ tenantId: "t1" });
        // @ts-expect-error -- missing required organizationId on insert()
        void byGeneric.insert(pgDb, { tenantId: "t1" });
        // @ts-expect-error -- missing required tenantId via config.required
        void byConfig.buildInsert({ organizationId: "o1" });
        // @ts-expect-error -- missing required overrides on buildMany()
        void byConfig.buildMany(2);

        // Valid call against NodePgDatabase
        void byGeneric.insert(pgDb, { tenantId: "t1", organizationId: "o1" });
      };
      expect(typeof _verifyCompileTimeChecks).toBe("function");
    });

    it.effect("generates deterministic samples via sampleEffect(count, seed)", () =>
      Effect.gen(function* () {
        const notesFactory = makeTableFactory(sqliteNotesTable, {
          required: ["tenantId"],
        });
        const run1 = yield* notesFactory.sampleEffect(3, 12345);
        const run2 = yield* notesFactory.sampleEffect(3, 12345);
        expect(run1).toHaveLength(3);
        expect(run1).toEqual(run2);
        for (const item of run1) {
          expect(typeof item.id).toBe("string");
          expect(typeof item.tenantId).toBe("string");
          expect(typeof item.body).toBe("string");
        }
      }),
    );

    it.effect("inserts single and batch rows via insert(), insertMany(), and insertEffect()", () =>
      Effect.gen(function* () {
        const insertedRows: Array<typeof settingsTable.$inferInsert> = [];
        const mockDb: DrizzleInsertDb<typeof settingsTable> = {
          insert: () => ({
            values: (
              input:
                | typeof settingsTable.$inferInsert
                | Array<typeof settingsTable.$inferInsert>,
            ) => ({
              returning: async () => {
                const list = Array.isArray(input) ? input : [input];
                insertedRows.push(...list);
                return list.map((row) => ({
                  key: row.key,
                  value: row.value,
                  updatedAt: row.updatedAt,
                }));
              },
            }),
          }),
        };

        const settingsFactory = makeTableFactory(settingsTable);
        const one = yield* Effect.promise(() =>
          settingsFactory.insert(mockDb, { key: "alpha" }),
        );
        expect(one.key).toBe("alpha");

        const many = yield* Effect.promise(() =>
          settingsFactory.insertMany(mockDb, 2, (i) => ({ key: `batch_${i}` })),
        );
        expect(many.map((r) => r.key)).toEqual(["batch_0", "batch_1"]);
        expect(insertedRows).toHaveLength(3);

        const viaEffect = yield* settingsFactory.insertEffect(mockDb, {
          key: "via_effect",
        });
        expect(viaEffect.key).toBe("via_effect");

        // Empty returning() produces typed FactoryError
        const emptyDb: DrizzleInsertDb<typeof settingsTable> = {
          insert: () => ({
            values: () => ({
              returning: async () => [],
            }),
          }),
        };
        const err = yield* Effect.flip(
          settingsFactory.insertEffect(emptyDb, { key: "missing" }),
        );
        expect(err).toBeInstanceOf(FactoryError);
        expect(err._tag).toBe("FactoryError");
        expect(err.table).toBe("app_settings");
      }),
    );
  });

  describe("postgres isolated test schema utilities", () => {
    it("quotes identifiers safely and generates valid test_* schema names within 63 chars", () => {
      expect(quotePgIdentifier("test_orders")).toBe('"test_orders"');
      expect(quotePgIdentifier('bad"name')).toBe('"bad""name"');

      const generated = makeIsolatedSchemaName("Feature-Board Integration!!!");
      expect(generated).toMatch(/^test_feature_board_integration_[0-9a-f]{12}$/);
      expect(generated.length).toBeLessThanOrEqual(63);
      expect(isSafeTestSchemaName(generated)).toBe(true);

      const veryLong = makeIsolatedSchemaName("a".repeat(120));
      expect(veryLong.length).toBeLessThanOrEqual(63);
      expect(isSafeTestSchemaName(veryLong)).toBe(true);

      expect(isSafeTestSchemaName("public")).toBe(false);
      expect(isSafeTestSchemaName("pg_catalog")).toBe(false);
      expect(isSafeTestSchemaName("test_a;drop")).toBe(false);
    });

    it("builds scoped connection URLs preserving other query params and startup options", () => {
      const scoped = withTestSchemaUrl(
        "postgresql://postgres:postgres@localhost:5432/app?sslmode=disable&options=-c%20statement_timeout%3D5000%20-c%20search_path%3Dold_schema",
        "test_orders_001122334455",
      );
      const parsed = new URL(scoped);
      expect(parsed.searchParams.get("sslmode")).toBe("disable");
      expect(parsed.searchParams.get("options")).toBe(
        '-c statement_timeout=5000 -c search_path="test_orders_001122334455"',
      );
    });

    it("refuses to drop non-test schemas like public or pg_catalog", async () => {
      await expect(
        dropIsolatedTestSchema(
          "postgresql://postgres:postgres@localhost:5432/app",
          "public",
        ),
      ).rejects.toBeInstanceOf(PostgresTestError);

      await expect(
        dropIsolatedTestSchema(
          "postgresql://postgres:postgres@localhost:5432/app",
          "pg_catalog",
        ),
      ).rejects.toBeInstanceOf(PostgresTestError);
    });
  });
});
