import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./api-surface.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const domainApi = resolve(root, "packages/domains/credits/src/api.ts");
const appApi = resolve(root, "packages/application/src/api.ts");
const featureContract = resolve(
  root,
  "packages/application/src/features/billing/contract.ts",
);
const platformContract = resolve(
  root,
  "packages/application/src/platform/contract.ts",
);
const domainService = resolve(root, "packages/domains/credits/src/service.ts");
const domainRecords = resolve(root, "packages/domains/credits/src/records.ts");
const listDefinitions = resolve(root, "packages/query/src/list.ts");

new RuleTester({ cwd: root }).run("api-surface", rule, {
  valid: [
    {
      filename: domainApi,
      code: `
        import { Schema } from "effect";
        import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        import { publicRecord } from "@tx-agent-kit/query";
        import { creditAccounts } from "./schema";
        export const CreditsApi = HttpApiGroup.make("credits");
        export const CreditAccountSchema = publicRecord(createSelectSchema(creditAccounts), {
          public: ["tenantId", "balance"],
          private: ["createdAt"],
        });
      `,
    },
    {
      filename: appApi,
      code: `
        import { HttpApi } from "effect/http-api";
        import { CreditsApi } from "@domains/credits/api";
        export const EdgeApi = HttpApi.make("edge").add(CreditsApi);
      `,
    },
    {
      // Service files are outside api.ts and may import schema.internal and server runtimes.
      filename: domainService,
      code: `
        import { creditLedger } from "./schema.internal";
        import { Database } from "@tx-agent-kit/runtime";
        import Stripe from "stripe";
      `,
    },
    {
      // No API surface can import a service, so its schemas may hold private columns.
      filename: domainService,
      code: `
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        const StoredAccount = createSelectSchema(creditAccounts);
      `,
    },
  ],
  invalid: [
    {
      filename: featureContract,
      code: "import { webhookEvents } from '@domains/billing/schema.internal';",
      errors: [{ messageId: "internalSchema" }],
    },
    {
      filename: featureContract,
      code: "import { Billing } from '@domains/billing';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: platformContract,
      code: "import { Database } from '@tx-agent-kit/runtime';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { secrets } from './schema.internal';",
      errors: [{ messageId: "internalSchema" }],
    },
    {
      filename: domainApi,
      code: "export { secrets } from './schema.internal.ts';",
      errors: [{ messageId: "internalSchema" }],
    },
    {
      filename: appApi,
      code: "import { webhookEvents } from '@domains/billing/schema.internal';",
      errors: [{ messageId: "internalSchema" }],
    },
    {
      filename: domainApi,
      code: "import { CreditService } from './service';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { drizzle } from 'drizzle-orm/node-postgres';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { drizzle } from 'drizzle-orm/d1';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { readFile } from 'node:fs/promises';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { Pool } from 'pg';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import Stripe from 'stripe';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: appApi,
      code: "import { CreditService } from '@domains/credits';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: appApi,
      code: "import { Database } from '@tx-agent-kit/runtime';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: listDefinitions,
      code: "import { runListQuery } from '@tx-agent-kit/runtime';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: listDefinitions,
      code: "import { Buffer } from 'node:buffer';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "type X = import('./service').CreditService;",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: `
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        export const CreditAccountSchema = createSelectSchema(creditAccounts);
      `,
      errors: [{ messageId: "undecidedColumns" }],
    },
    {
      filename: featureContract,
      code: `
        import { createInsertSchema as insert } from "drizzle-orm/effect-schema";
        const input = insert(creditAccounts);
      `,
      errors: [{ messageId: "undecidedColumns" }],
    },
    {
      // Only the first argument is checked by publicRecord.
      filename: domainApi,
      code: `
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        publicRecord(Account, createSelectSchema(creditAccounts));
      `,
      errors: [{ messageId: "undecidedColumns" }],
    },
    {
      filename: domainApi,
      code: `
        import * as derive from "drizzle-orm/effect-schema";
        export const CreditAccountSchema = derive.createSelectSchema(creditAccounts);
      `,
      errors: [{ messageId: "undecidedColumns" }],
    },
    {
      // api.ts may import this file, so the same rule applies.
      filename: domainRecords,
      code: `
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        export const CreditAccountSchema = createSelectSchema(creditAccounts);
      `,
      errors: [{ messageId: "undecidedColumns" }],
    },
  ],
});
