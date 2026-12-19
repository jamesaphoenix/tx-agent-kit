import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./no-raw-db-outside-domains.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const appOp = resolve(root, "packages/application/src/operations/notes.ts");
const apiFile = resolve(root, "apps/api/src/index.ts");
const domainService = resolve(root, "packages/domains/notes/src/service.ts");
const appTest = resolve(root, "packages/application/src/notes.integration.test.ts");

new RuleTester({ cwd: root }).run("no-raw-db-outside-domains", rule, {
  valid: [
    // Domain services own raw Drizzle calls
    {
      filename: domainService,
      code: "import { Database } from '@tx-agent-kit/runtime'; db.select().from(notes); db.insert(notes).values({});",
    },
    // Tests and testing.ts are excluded
    {
      filename: appTest,
      code: "import { connect } from '@tx-agent-kit/runtime'; connect(env.CONTROL_DB).insert(user).values({});",
    },
    {
      filename: resolve(root, "packages/application/src/testing.ts"),
      code: "db.select().from(user);",
    },
    // Non-Drizzle .delete / .update / .select calls must NOT false-positive
    {
      filename: apiFile,
      code: `
        headers.delete("tracestate");
        cleanups.delete(cleanup);
        Metric.update(counter, 1);
        createHash("sha256").update(value);
        HttpApiEndpoint.delete("removeItem", "/api/items/:id", { success: Out });
        inputElement.select();
      `,
    },
  ],
  invalid: [
    {
      filename: appOp,
      code: "import { connect } from '@tx-agent-kit/runtime'; connect(env.CONTROL_DB).select().from(organization);",
      errors: [{ messageId: "rawDb" }],
    },
    {
      filename: appOp,
      code: "import { connect } from '@tx-agent-kit/runtime'; const handle = connect(env.CONTROL_DB); handle.insert(subscriptions).values(row);",
      errors: [{ messageId: "rawDb" }],
    },
    {
      filename: appOp,
      code: "import { ControlDatabase } from '@tx-agent-kit/runtime'; ControlDatabase.use((handle) => handle.update(billingPreferences).set({ enabled: true }));",
      errors: [{ messageId: "rawDb" }],
    },
    {
      filename: appOp,
      code: "import { organization } from '@tx-agent-kit/organization/schema'; db.delete(organization).where(eq(organization.id, id));",
      errors: [{ messageId: "rawDb" }],
    },
    {
      filename: apiFile,
      code: "import { drizzle } from 'drizzle-orm/node-postgres'; const client = drizzle(pool); client.delete(items);",
      errors: [{ messageId: "rawDb" }],
    },
  ],
});
