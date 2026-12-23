import { Context } from "effect";
import { expect, it } from "vitest";
import {
  checkApplicationEntry,
  checkDependencyCycles,
  checkDomainNames,
  checkFeatureFolders,
  checkOwnership,
  schemaTables,
} from "./project";

it("discovers multiline renamed and namespaced table factories for ownership comparison", () => {
  const path = "packages/domains/notes/src/schema.ts";
  const tables = schemaTables(
    path,
    "import { sqliteTable as table } from 'drizzle-orm/sqlite-core'; export const notes = table(\n 'notes', {});",
  );
  expect(tables).toEqual([{ name: "notes", owner: "notes", path }]);
  expect(
    schemaTables(
      path,
      "import * as sqlite from 'drizzle-orm/sqlite-core'; export const notes = sqlite.sqliteTable('notes', {});",
    ),
  ).toEqual(tables);
  expect(
    schemaTables(
      path,
      "import * as sqlite from 'drizzle-orm/sqlite-core'; sqlite['sqliteTable']('notes', {});",
    ),
  ).toEqual(tables);
  expect(
    schemaTables(
      path,
      "const sqlite = { sqliteTable() {} }; sqlite.sqliteTable('fake', {});",
    ),
  ).toEqual([]);
});
it("rejects missing, wrong and duplicate ownership while accepting matching domain declarations", () => {
  const tables = [
    {
      name: "notes",
      owner: "notes",
      path: "packages/domains/notes/src/schema.ts",
    },
  ];
  expect(checkOwnership(tables, [])).toHaveLength(1);
  expect(
    checkOwnership(tables, [{ name: "notes", owner: "email" }]),
  ).toHaveLength(1);
  expect(checkOwnership(tables, [{ name: "notes", owner: "notes" }])).toEqual(
    [],
  );
  expect(
    checkOwnership(tables, [
      { name: "notes", owner: "notes" },
      { name: "notes", owner: "email" },
    ]),
  ).toContain("Duplicate table ownership: notes");
  expect(
    checkOwnership([...tables, ...tables], [{ name: "notes", owner: "notes" }]),
  ).toContain(`${tables[0].path}: duplicate table declaration notes`);
  expect(checkOwnership([], [{ name: "notes", owner: "notes" }])).toContain(
    "Registered table has no domain declaration: notes",
  );
});
it("rejects cyclic declared dependencies, even if their schema-only edges have no executable import", () => {
  expect(
    checkDependencyCycles({
      application: ["credits", "feature"],
      credits: ["outbox"],
      feature: ["outbox"],
      outbox: [],
    }),
  ).toEqual([]);
  expect(
    checkDependencyCycles({ credits: ["feature"], feature: ["credits"] }),
  ).toEqual(["Circular package dependency: credits -> feature -> credits"]);
  expect(checkDependencyCycles({ credits: ["credits"] })).toEqual([
    "Circular package dependency: credits -> credits",
  ]);
});

it.each([['drizzle-orm/pg-core','pgTable'],['@tx-agent-kit/runtime/schema','table'],['@tx-agent-kit/runtime/schema','tenantTable']])('finds domain tables through %s', (module, factory) => {
  expect(schemaTables('packages/domains/demo/src/schema.ts', `import { ${factory} as create } from '${module}'; export const demo = create('demo', {});`)).toEqual([{name:'demo',owner:'demo',path:'packages/domains/demo/src/schema.ts'}]);
  expect(schemaTables('packages/domains/demo/src/schema.internal.ts', `import { ${factory} as create } from '${module}'; export const internalDemo = create('demo_internal', {});`)).toEqual([{name:'demo_internal',owner:'demo',path:'packages/domains/demo/src/schema.internal.ts'}]);
});

it("supports table ownership split across schema.ts and schema.internal.ts while rejecting cross-file duplicates", () => {
  const pub = schemaTables(
    "packages/domains/auth/src/schema.ts",
    "import { pgTable } from 'drizzle-orm/pg-core'; export const user = pgTable('user', {});",
  );
  const internal = schemaTables(
    "packages/domains/auth/src/schema.internal.ts",
    "import { pgTable } from 'drizzle-orm/pg-core'; export const session = pgTable('session', {});",
  );
  expect(
    checkOwnership(
      [...pub, ...internal],
      [
        { name: "user", owner: "auth" },
        { name: "session", owner: "auth" },
      ],
    ),
  ).toEqual([]);
  const duplicateInternal = schemaTables(
    "packages/domains/auth/src/schema.internal.ts",
    "import { pgTable } from 'drizzle-orm/pg-core'; export const user = pgTable('user', {});",
  );
  expect(
    checkOwnership(
      [...pub, ...duplicateInternal],
      [{ name: "user", owner: "auth" }],
    ),
  ).toContain(
    "packages/domains/auth/src/schema.internal.ts: duplicate table declaration user",
  );
});

it("names each domain package after its folder and keeps the scope for domains", () => {
  expect(
    checkDomainNames([
      { directory: "packages/domains/feedback", name: "@domains/feedback" },
      { directory: "packages/runtime", name: "@tx-agent-kit/runtime" },
    ]),
  ).toEqual([]);
  expect(
    checkDomainNames([
      { directory: "packages/domains/feedback", name: "@tx-agent-kit/feedback" },
      { directory: "packages/domains/billing", name: "@domains/payments" },
      { directory: "packages/runtime", name: "@domains/runtime" },
    ]),
  ).toHaveLength(3);
});

it("keeps the services of domains out of what the application exports", () => {
  const Credits = Context.Reference("@domains/credits/service/Credits", {
    defaultValue: () => 0,
  });
  const RequestApp = Context.Reference(
    "@tx-agent-kit/application/platform/application/RequestApp",
    { defaultValue: () => "" },
  );
  expect(
    checkApplicationEntry({ RequestApp, limit: 6, sweep: () => [] }),
  ).toEqual([]);
  expect(checkApplicationEntry({ RequestApp, Credits })).toEqual([
    expect.stringContaining("exports Credits, the service of a domain"),
  ]);
});

it("wants a feature folder for each domain the features import, and allows extra ones", () => {
  const billing = {
    path: "billing/contract.ts",
    content:
      'import { Invoice } from "@domains/billing/api"; import { READ } from "../../platform/contract";',
  };
  const jobs = {
    path: "native-jobs/operations.ts",
    content:
      'import { Billing } from "@domains/billing"; import { Credits } from "@domains/credits"; import type { Account } from "@domains/credits/api";',
  };
  const credits = {
    path: "credits/operations.ts",
    content: 'import { Credits } from "@domains/credits";',
  };
  expect(checkFeatureFolders([billing, jobs, credits])).toEqual([]);
  expect(
    checkFeatureFolders([
      billing,
      jobs,
      { ...credits, path: "billing/operations.ts" },
      { path: "jobs/contract.ts", content: 'export { Job } from "@domains/outbox/api";' },
    ]),
  ).toEqual([
    "packages/application/src/features/credits is missing. Features import @domains/credits, so move its operations into a folder with that name, or rename the folder that holds them. Imported by: native-jobs/operations.ts, billing/operations.ts",
    "packages/application/src/features/outbox is missing. Features import @domains/outbox, so move its operations into a folder with that name, or rename the folder that holds them. Imported by: jobs/contract.ts",
  ]);
});
