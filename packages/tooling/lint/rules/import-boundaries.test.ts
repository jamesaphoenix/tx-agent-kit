import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./import-boundaries.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const service = resolve(root, "packages/domains/notes/src/service.ts");
const schema = resolve(root, "packages/domains/notes/src/schema.ts");
const browser = resolve(root, "apps/web/src/page.tsx");
const db = resolve(root, "packages/db/src/control.ts");
const app = resolve(root, "apps/api/src/handler.ts");
const appTest = resolve(root, "apps/api/src/handler.test.ts");
const domainError = [{ messageId: "domain" }];

new RuleTester({ cwd: root }).run("import-boundaries", rule, {
  valid: [
    {
      filename: resolve(root, "packages/application/src/application.ts"),
      code: "import { Email } from '@tx-agent-kit/email';",
    },
    {
      filename: resolve(root, "packages/application/src/example.test.ts"),
      code: "import { testFactories } from '@tx-agent-kit/auth/testing';",
    },
    {
      filename: service,
      code: "import { Email } from '@tx-agent-kit/email'; import { notes } from './schema';",
    },
    {
      filename: service,
      code: "import { Database } from '@tx-agent-kit/runtime';",
    },
    {
      filename: schema,
      code: "export { emailSends } from '@tx-agent-kit/email/schema';",
    },
    {
      filename: db,
      code: "import { controlTables } from '@tx-agent-kit/email/schema';",
    },
    {
      filename: db,
      code: "import { internalTables } from '@tx-agent-kit/auth/schema.internal';",
    },
    {
      filename: service,
      code: "import { compileListQuery } from '@tx-agent-kit/query/drizzle';",
    },
    {
      filename: resolve(root, "scripts/worktree/context.ts"),
      code: "import { availablePortPromise } from '@tx-agent-kit/local-runtime/state'; import { causeCode } from '@tx-agent-kit/local-runtime/errors';",
    },
    {
      filename: resolve(root, "packages/domains/notes/src/api.ts"),
      code: "import { AppHttpErrors } from '@tx-agent-kit/runtime/errors';",
    },
    {
      filename: browser,
      code: "import { Effect } from 'effect'; import * as UI from 'effect/ui'; import { DevTools } from '@effect/ui-devtools';",
    },
    {
      filename: browser,
      code: "import { AppApi, EdgeApi, makeAppClient } from '@tx-agent-kit/application/api'; import { Filter } from '@tx-agent-kit/query'; import { APP_NAME } from '@tx-agent-kit/config';",
    },
    {
      filename: browser,
      code: "import { AppHttpErrors } from '@tx-agent-kit/runtime/errors'; import { canonicalJson } from '@tx-agent-kit/runtime/json'; import { isLocalhostUrl } from '@tx-agent-kit/runtime/url';",
    },
    {
      filename: browser,
      code: "const fixture = 'import { db } from drizzle-orm/node-postgres';",
    },
    // Apps reach domains through the application layer and its public subpaths.
    {
      filename: app,
      code: "import { createApplication } from '@tx-agent-kit/application'; import { CreditsApi } from '@tx-agent-kit/application/api';",
    },
    // Infrastructure packages are not domains.
    {
      filename: app,
      code: "import { run } from '@tx-agent-kit/runtime'; import { publicPages } from '@tx-agent-kit/config'; import { Filter } from '@tx-agent-kit/query'; import { causeCode } from '@tx-agent-kit/local-runtime/errors';",
    },
    // App tests may build rows with a domain's /testing factories.
    {
      filename: appTest,
      code: "import { createMeteredActionsFactory } from '@tx-agent-kit/credits/testing';",
    },
  ],
  invalid: [
    // Imports only point down: packages/domains -> packages/application -> apps.
    ...[
      { filename: service, code: "import type { Actor } from '@tx-agent-kit/application/api';" },
      { filename: service, code: "import { createApi } from '@tx-agent-kit/api';" },
      {
        filename: resolve(root, "packages/application/src/application.ts"),
        code: "import { createMcp } from '@tx-agent-kit/mcp';",
      },
      {
        filename: resolve(root, "packages/application/src/application.ts"),
        code: "export * from '../../../apps/api/src/index';",
      },
      {
        filename: resolve(root, "packages/local-runtime/src/dev.ts"),
        code: "import { run } from '@tx-agent-kit/application';",
      },
      {
        filename: resolve(root, "packages/runtime/src/env.ts"),
        code: "import { Email } from '@tx-agent-kit/email';",
      },
      {
        filename: resolve(root, "packages/runtime/src/env.ts"),
        code: "import { Email } from '../../domains/email/src/index';",
      },
    ].map((entry) => ({ ...entry, errors: [{ messageId: "upward" }] })),
    ...[
      "import { CreditsListQuery } from '@tx-agent-kit/credits/api';",
      "import { Credits } from '@tx-agent-kit/credits';",
      "import type { OutboxMessage } from '@tx-agent-kit/outbox';",
      "export { NativeJobSchema } from '@tx-agent-kit/native-jobs';",
      "const auth = import('@tx-agent-kit/auth');",
      "import { user } from '../../../packages/domains/auth/src/schema';",
    ].map((code) => ({ filename: app, code, errors: domainError })),
    {
      filename: appTest,
      code: "import { user } from '@tx-agent-kit/auth';",
      errors: domainError,
    },
    {
      filename: browser,
      code: "import { CreditsApi } from '@tx-agent-kit/credits/api';",
      errors: domainError,
    },
    ...[
      "import { x } from './testing';",
      "export * from './edge.faker';",
      "const x=import('./edge.msw');",
    ].map((code) => ({ filename: service, code, errors: 1 })),
    {
      filename: service,
      code: "import { testFactories } from '@tx-agent-kit/auth/testing';",
      errors: 1,
    },
    {
      filename: service,
      code: "import { secrets } from '@tx-agent-kit/auth/schema.internal';",
      errors: 1,
    },
    {
      filename: resolve(root, "scripts/worktree/context.ts"),
      code: "import { ProcessSupervisor } from '@tx-agent-kit/local-runtime/process';",
      errors: 1,
    },
    ...[
      "export { Email } from '@tx-agent-kit/email/src/service';",
      "import { x } from '../../email/src/schema';",
      "const x = import('@tx-agent-kit/email/src/schema');",
      "type X = import('@tx-agent-kit/email/src/service').Email;",
      "const x = require('@tx-agent-kit/email/src/service');",
      "import x = require('@tx-agent-kit/email/src/service');",
      "export * from '@tx-agent-kit/email/src/service';",
      "const x = import(`@tx-agent-kit/email/src/service`);",
      "import { x } from '../../../../runtime/src/index';",
    ].map((code) => ({ filename: service, code, errors: 1 })),
    {
      filename: service,
      code: "import { Application } from '@tx-agent-kit/application';",
      errors: 1,
    },
    {
      filename: schema,
      code: "import { Database } from '@tx-agent-kit/runtime';",
      errors: 1,
    },
    {
      filename: db,
      code: "import { controlTables } from '@tx-agent-kit/email';",
      errors: 1,
    },
    ...[
      "import { Email } from '@tx-agent-kit/email';",
      "import { Email } from '@tx-agent-kit/email/schema';",
      "import { Secrets } from '@tx-agent-kit/auth/schema.internal';",
      "import { Application } from '@tx-agent-kit/application';",
      "import { Database } from '@tx-agent-kit/runtime';",
      "import { controlSchema } from '@tx-agent-kit/db';",
      "import { eq } from 'drizzle-orm';",
      "const db = import('drizzle-orm/node-postgres');",
      "import { run } from '../../../packages/application/src/index';",
      "import { compileListQuery } from '@tx-agent-kit/query/drizzle';",
    ].map((code) => ({ filename: browser, code, errors: 1 })),
  ],
});
