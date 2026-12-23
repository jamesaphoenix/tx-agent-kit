import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  bigint,
  boolean,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  integer as sqliteInteger,
  sqliteTable,
  text as sqliteText,
} from "drizzle-orm/sqlite-core";
import {
  FactoryError,
  makeFactoryContext,
  makeTableFactory,
  type DrizzleInsertDb,
  type FactoryContext,
} from "./index";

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

const newContext = (start?: number) =>
  makeFactoryContext({ namespace: "t", ...(start === undefined ? {} : { start }) });

describe("@tx-agent-kit/testing", () => {
  describe("makeFactoryContext", () => {
    const taskFactory = makeTableFactory(tasksTable);
    const ids = (context: ReturnType<typeof newContext>) =>
      taskFactory
        .buildMany(context, 3, { tenantId: "tenant", organizationId: "org" })
        .flatMap(({ id, title, contactEmail, slug, code }) => [id, title, contactEmail, slug, code]);

    it("gives the same values for the same namespace and start", () => {
      expect(ids(newContext())).toEqual(ids(newContext()));
      expect(taskFactory.buildInsert(newContext(7)).title).toBe("title-t-7");
    });

    it("never gives two rows the same unique value, not even in two namespaces", () => {
      const values = ["w1", "w2", "w11"].flatMap((namespace) =>
        ids(makeFactoryContext({ namespace })),
      );
      expect(new Set(values).size).toBe(values.length);
    });
  });

  describe("makeTableFactory", () => {
    it("synthesizes deterministic defaults, keeps nullable *Id columns null, and satisfies insertSchema", () => {
      const taskFactory = makeTableFactory<
        typeof tasksTable,
        "tenantId" | "organizationId"
      >(tasksTable, {
        defaults: ({ seq }) => ({
          title: `Task #${seq}`,
          metadata: { source: "factory" },
        }),
      });
      const context = newContext();

      const insertRow = taskFactory.buildInsert(context, {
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
      expect(insertRow.id).toMatch(/^[0-9a-f]{8}-0000-4000-8000-000000000001$/);
      expect(insertRow.title).toBe("Task #1");
      expect(insertRow.contactEmail).toBe("test-t-1@example.test");
      expect(insertRow.slug).toBe("tasks-t-1");
      expect(insertRow.code).toBe("code-t-1");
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
      const assigned = taskFactory.buildRow(context, {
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
      expect(() => taskFactory.buildInsert(newContext(), overrides)).toThrow();
      expect(() => taskFactory.buildRow(newContext(), overrides)).toThrow();
      expect(() => taskFactory.buildMany(newContext(), 1, overrides)).toThrow();
    });

    it("leaves serial, identity and generated columns to the database, and numbers them in a finished row", () => {
      // oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
      const countersFactory = makeTableFactory(pgTable("counters", {
        serial: serial("serial"),
        always: integer("always").generatedAlwaysAsIdentity(),
        byDefault: integer("by_default").generatedByDefaultAsIdentity(),
        double: integer("double").generatedAlwaysAs(sql`serial * 2`).notNull(),
        name: text("name").notNull(),
      }));
      expect(countersFactory.buildInsert(newContext())).toEqual({ name: "name-t-1" });
      expect(countersFactory.buildInsert(newContext(), { serial: 7 })).toEqual({
        serial: 7,
        name: "name-t-1",
      });
      expect(countersFactory.buildRow(newContext())).toEqual({
        serial: 1,
        always: 1,
        byDefault: 1,
        double: 1,
        name: "name-t-1",
      });
    });

    it("takes a declared default before null", () => {
      // oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
      const flagsFactory = makeTableFactory(pgTable("flags", {
        enabled: boolean("enabled").default(true),
        label: text("label").$defaultFn(() => "from the function"),
        createdAt: timestamp("created_at").defaultNow(),
        note: text("note"),
      }));
      expect(flagsFactory.buildInsert(newContext())).toEqual({
        enabled: true,
        label: "from the function",
        createdAt: null,
        note: null,
      });
    });

    it("throws for a column type it has no rule for, until the column gets a value", () => {
      // oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
      const hostsTable = pgTable("hosts", { address: inet("address").notNull() });
      expect(() => makeTableFactory(hostsTable).buildInsert(newContext())).toThrow(
        'No rule makes a value for "hosts.address" (inet).',
      );
      const defaults = () => ({ address: "127.0.0.1" });
      expect(makeTableFactory(hostsTable, { defaults }).buildInsert(newContext())).toEqual(defaults());
    });

    it("shortens the start of a value that must be short, and keeps its unique end", () => {
      // oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
      const couponsFactory = makeTableFactory(pgTable("coupons", {
        reference: varchar("reference", { length: 6 }).notNull(),
        email: varchar("email", { length: 20 }).notNull(),
        tags: text("tags").array().notNull(),
      }));
      expect(couponsFactory.buildInsert(newContext(12))).toEqual({
        reference: "r-t-12",
        email: "te-t-12@example.test",
        tags: [],
      });
    });

    it("supports tables with no required FKs and buildMany with static or per-index overrides", () => {
      const settingsFactory = makeTableFactory(settingsTable);
      const single = settingsFactory.buildInsert(newContext());
      expect(single.key).toBe("key-t-1");
      expect(single.value).toEqual({});
      expect(typeof single.updatedAt).toBe("number");
      expect(single.updatedAt).toBeGreaterThan(1_700_000_000_000);

      const batch = settingsFactory.buildMany(newContext(), 3, (index) => ({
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

      const validA = byGeneric.buildInsert(newContext(), {
        tenantId: "t1",
        organizationId: "o1",
      });
      const validB = byConfig.buildInsert(newContext(), {
        tenantId: "t1",
        organizationId: "o1",
      });
      expect(validA.tenantId).toBe("t1");
      expect(validB.organizationId).toBe("o1");

      // Compile-time checks: omitting required FKs MUST be a TypeScript error
      const _verifyCompileTimeChecks = (context: FactoryContext, pgDb: NodePgDatabase) => {
        // @ts-expect-error -- missing required tenantId and organizationId
        void byGeneric.buildInsert(context);
        // @ts-expect-error -- missing required organizationId
        void byGeneric.buildInsert(context, { tenantId: "t1" });
        // @ts-expect-error -- missing required organizationId on insert()
        void byGeneric.insert(context, pgDb, { tenantId: "t1" });
        // @ts-expect-error -- missing required tenantId via config.required
        void byConfig.buildInsert(context, { organizationId: "o1" });
        // @ts-expect-error -- missing required overrides on buildMany()
        void byConfig.buildMany(context, 2);

        // Valid call against NodePgDatabase
        void byGeneric.insert(context, pgDb, { tenantId: "t1", organizationId: "o1" });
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
        const context = newContext();
        const one = yield* Effect.promise(() =>
          settingsFactory.insert(context, mockDb, { key: "alpha" }),
        );
        expect(one.key).toBe("alpha");

        const many = yield* Effect.promise(() =>
          settingsFactory.insertMany(context, mockDb, 2, (i) => ({ key: `batch_${i}` })),
        );
        expect(many.map((r) => r.key)).toEqual(["batch_0", "batch_1"]);
        expect(insertedRows).toHaveLength(3);

        const viaEffect = yield* settingsFactory.insertEffect(context, mockDb, {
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
          settingsFactory.insertEffect(context, emptyDb, { key: "missing" }),
        );
        expect(err).toBeInstanceOf(FactoryError);
        expect(err._tag).toBe("FactoryError");
        expect(err.table).toBe("app_settings");

        // Anything else keeps the original error, with the code of the database.
        const refused = Object.assign(new Error("duplicate key value"), { code: "23505" });
        const refusingDb: DrizzleInsertDb<typeof settingsTable> = {
          insert: () => ({
            values: () => ({
              returning: () => Promise.reject(new Error("Failed query", { cause: refused })),
            }),
          }),
        };
        const failed = yield* Effect.flip(
          settingsFactory.insertEffect(context, refusingDb, { key: "taken" }),
        );
        expect(failed).toMatchObject({
          _tag: "FactoryError",
          table: "app_settings",
          message: "Failed query",
          cause: { message: "Failed query", cause: refused },
        });
      }),
    );
  });
});
