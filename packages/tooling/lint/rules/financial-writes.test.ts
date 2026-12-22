import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./financial-writes.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const creditsService = resolve(root, "packages/domains/credits/src/service.ts");
const creditsMetering = resolve(root, "packages/domains/credits/src/metering.ts");
const workerCleanup = resolve(root, "apps/worker/src/cleanup.ts");
const appFile = resolve(root, "packages/application/src/workflows/billing-events.ts");

new RuleTester({ cwd: root }).run("financial-writes", rule, {
  valid: [
    {
      filename: creditsService,
      code: "db.insert(creditLedger).values({});",
    },
    {
      filename: creditsService,
      code: "db.insert(creditReversals).values({});",
    },
    {
      filename: creditsMetering,
      code: "db.insert(budgetFundings).values({});",
    },
    {
      filename: creditsMetering,
      code: "db.update(jobBudgets).set({ status: 'closed' });",
    },
    {
      filename: creditsMetering,
      code: "db.update(meteredActions).set({ state: 'recorded' });",
    },
    {
      filename: creditsMetering,
      code: "db.update(budgetRequests).set({ status: 'approved' });",
    },
    {
      filename: creditsMetering,
      code: "sql`UPDATE job_budgets SET status = ${status} WHERE job_id = ${id}`;",
    },
    {
      filename: creditsService,
      code: "db.update(creditAccounts).set({ frozen: true });",
    },
    {
      filename: creditsService,
      code: "db.insert(creditReservations).values({});",
    },
    {
      filename: resolve(root, "apps/api/src/api.ts"),
      code: "const text = 'Financial ledger';",
    },
    {
      filename: resolve(root, "packages/application/src/test.test.ts"),
      code: "db.delete(creditLedger);",
    },
  ],
  invalid: [
    // Interpolated template literals MUST be caught
    {
      filename: creditsService,
      code: "sql`UPDATE credit_ledger SET amount = ${amount} WHERE id = ${id}`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: workerCleanup,
      code: "sql`DELETE FROM credit_ledger WHERE id = ${id}`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: workerCleanup,
      code: "sql`DELETE FROM ${creditLedger} WHERE id = ${id}`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: workerCleanup,
      code: "sql`UPDATE public.usage_records SET amount = ${0} WHERE id = ${id}`;",
      errors: [{ messageId: "retention" }],
    },
    // All 7 tables: DELETE forbidden everywhere (even inside credits domain)
    ...[
      "credit_ledger",
      "usage_records",
      "credit_reversals",
      "budget_fundings",
      "metered_actions",
      "budget_requests",
      "job_budgets",
    ].map((table) => ({
      filename: creditsService,
      code: `sql\`DELETE FROM ${table} WHERE id = \${id}\`;`,
      errors: [{ messageId: "retention" }],
    })),
    ...[
      "creditLedger",
      "usageRecords",
      "creditReversals",
      "budgetFundings",
      "meteredActions",
      "budgetRequests",
      "jobBudgets",
    ].map((symbol) => ({
      filename: creditsMetering,
      code: `db.delete(${symbol});`,
      errors: [{ messageId: "retention" }],
    })),
    // Append-only 4 tables: UPDATE forbidden even inside credits domain
    ...[
      "credit_ledger",
      "usage_records",
      "credit_reversals",
      "budget_fundings",
    ].map((table) => ({
      filename: creditsService,
      code: `sql\`UPDATE ${table} SET amount = \${1} WHERE id = \${id}\`;`,
      errors: [{ messageId: "retention" }],
    })),
    ...[
      "creditLedger",
      "usageRecords",
      "creditReversals",
      "budgetFundings",
    ].map((symbol) => ({
      filename: creditsService,
      code: `db.update(${symbol}).set({});`,
      errors: [{ messageId: "retention" }],
    })),
    // All 7 tables: INSERT forbidden outside credits domain
    ...[
      "credit_ledger",
      "usage_records",
      "credit_reversals",
      "budget_fundings",
      "metered_actions",
      "budget_requests",
      "job_budgets",
    ].map((table) => ({
      filename: appFile,
      code: `sql\`INSERT INTO ${table} VALUES (\${id})\`;`,
      errors: [{ messageId: "writer" }],
    })),
    // State tables: UPDATE forbidden outside credits domain
    ...[
      "metered_actions",
      "budget_requests",
      "job_budgets",
    ].map((table) => ({
      filename: appFile,
      code: `sql\`UPDATE ${table} SET status = \${status} WHERE id = \${id}\`;`,
      errors: [{ messageId: "writer" }],
    })),
    ...[
      "meteredActions",
      "budgetRequests",
      "jobBudgets",
    ].map((symbol) => ({
      filename: appFile,
      code: `import { ${symbol} } from '@tx-agent-kit/credits/schema'; db.update(${symbol}).set({});`,
      errors: [{ messageId: "writer" }],
    })),
    // Aliased imports
    {
      filename: appFile,
      code: "import { creditLedger as ledger } from '@tx-agent-kit/credits'; db.insert(ledger);",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: creditsService,
      code: "import { creditReversals as rev } from './schema'; db.update(rev).set({});",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: workerCleanup,
      code: "db.prepare('DELETE FROM usage_records WHERE created_at < ?');",
      errors: [{ messageId: "retention" }],
    },
    // DELETE FROM ONLY, TRUNCATE, MERGE INTO, REPLACE INTO, INSERT OR REPLACE INTO
    {
      filename: creditsService,
      code: "sql`DELETE FROM ONLY credit_ledger WHERE id = ${id}`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: workerCleanup,
      code: "sql`TRUNCATE TABLE credit_ledger`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: creditsService,
      code: "sql`TRUNCATE ONLY credit_accounts`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: creditsService,
      code: "sql`MERGE INTO credit_ledger USING src ON credit_ledger.id = src.id`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: appFile,
      code: "sql`MERGE INTO credit_accounts USING src ON credit_accounts.tenant_id = src.tenant_id`;",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: creditsService,
      code: "sql`REPLACE INTO usage_records VALUES (${id})`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: creditsService,
      code: "sql`INSERT OR REPLACE INTO credit_ledger VALUES (${id})`;",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: appFile,
      code: "sql`INSERT OR REPLACE INTO credit_reservations VALUES (${id})`;",
      errors: [{ messageId: "writer" }],
    },
    // credit_accounts and credit_reservations writer ownership & retention
    {
      filename: appFile,
      code: "db.update(creditAccounts).set({ balance: 999 });",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: appFile,
      code: "db.update(creditReservations).set({ state: 'released' });",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: appFile,
      code: "sql`UPDATE credit_accounts SET balance = ${999} WHERE tenant_id = ${id}`;",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: appFile,
      code: "sql`INSERT INTO credit_reservations VALUES (${id})`;",
      errors: [{ messageId: "writer" }],
    },
    {
      filename: creditsService,
      code: "db.delete(creditAccounts);",
      errors: [{ messageId: "retention" }],
    },
    {
      filename: creditsService,
      code: "db.delete(creditReservations);",
      errors: [{ messageId: "retention" }],
    },
  ],
});
