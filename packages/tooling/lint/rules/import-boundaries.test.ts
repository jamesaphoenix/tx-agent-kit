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

new RuleTester({ cwd: root }).run("import-boundaries", rule, {
  valid: [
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
      filename: resolve(root, "packages/domains/notes/src/api.ts"),
      code: "import { AppHttpErrors } from '@tx-agent-kit/runtime/errors';",
    },
    {
      filename: browser,
      code: "import { Effect } from 'effect'; import * as UI from 'effect/ui'; import { DevTools } from '@effect/ui-devtools';",
    },
    {
      filename: browser,
      code: "import { AppApi, EdgeApi, makeAppClient } from '@tx-agent-kit/application/api'; import { CreditsApi } from '@tx-agent-kit/credits/api'; import { Filter } from '@tx-agent-kit/query'; import { APP_NAME } from '@tx-agent-kit/config';",
    },
    {
      filename: browser,
      code: "import { AppHttpErrors } from '@tx-agent-kit/runtime/errors'; import { canonicalJson } from '@tx-agent-kit/runtime/json'; import { isLocalhostUrl } from '@tx-agent-kit/runtime/url';",
    },
    {
      filename: browser,
      code: "const fixture = 'import { db } from drizzle-orm/node-postgres';",
    },
  ],
  invalid: [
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
