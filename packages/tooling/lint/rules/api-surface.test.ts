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

new RuleTester({ cwd: root }).run("api-surface", rule, {
  valid: [
    {
      filename: domainApi,
      code: `
        import { Schema } from "effect";
        import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
        import { createSelectSchema } from "drizzle-orm/effect-schema";
        import { creditAccounts } from "./schema";
        export const CreditsApi = HttpApiGroup.make("credits");
      `,
    },
    {
      filename: appApi,
      code: `
        import { HttpApi } from "effect/http-api";
        import { CreditsApi } from "@tx-agent-kit/credits/api";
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
  ],
  invalid: [
    {
      filename: featureContract,
      code: "import { webhookEvents } from '@tx-agent-kit/billing/schema.internal';",
      errors: [{ messageId: "internalSchema" }],
    },
    {
      filename: featureContract,
      code: "import { Billing } from '@tx-agent-kit/billing';",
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
      code: "import { webhookEvents } from '@tx-agent-kit/billing/schema.internal';",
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
      code: "import { CreditService } from '@tx-agent-kit/credits';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: appApi,
      code: "import { Database } from '@tx-agent-kit/runtime';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "import { compileListQuery } from '@tx-agent-kit/query/drizzle';",
      errors: [{ messageId: "serverModule" }],
    },
    {
      filename: domainApi,
      code: "type X = import('./service').CreditService;",
      errors: [{ messageId: "serverModule" }],
    },
  ],
});
