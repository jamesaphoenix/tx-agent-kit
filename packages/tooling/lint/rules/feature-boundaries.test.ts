import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./feature-boundaries.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const operations = resolve(root, "packages/application/src/features/billing/operations.ts");
const page = resolve(root, "apps/web/src/features/billing/billing-page.ts");
const component = resolve(root, "apps/web/src/features/billing/components/form.ts");
const shared = resolve(root, "apps/web/src/components/shared/card.ts");
const lib = resolve(root, "apps/web/src/lib/errors.ts");
const shell = resolve(root, "apps/web/src/app/routes.ts");

new RuleTester({ cwd: root }).run("feature-boundaries", rule, {
  valid: [
    { filename: operations, code: "import * as contract from './contract'; import { settle } from '../../workflows/settle-credits';" },
    { filename: page, code: "import { Form } from './components/form'; import { MembersQuery } from '@/features/organization/queries';" },
    { filename: component, code: "import { StripeMount } from '../stripe-mount'; import { Button } from '@/components/ui/button';" },
    { filename: shared, code: "import { Button } from '@/components/ui/button';" },
    { filename: shell, code: "import { BillingPage } from '@/features/billing/billing-page';" },
  ],
  invalid: [
    { filename: operations, code: "import { x } from '../email/operations';", errors: [{ messageId: "application" }] },
    { filename: operations, code: "export { x } from '../email/contract';", errors: [{ messageId: "application" }] },
    { filename: operations, code: "import { x } from '../email';", errors: [{ messageId: "application" }] },
    { filename: page, code: "import { x } from '../email/email-page';", errors: [{ messageId: "web" }] },
    { filename: component, code: "const x = import('@/features/email/components/form');", errors: [{ messageId: "web" }] },
    { filename: page, code: "import { x } from '@/features/email/components/queries';", errors: [{ messageId: "web" }] },
    { filename: page, code: "type X = import('@/features/email/email-page').X;", errors: [{ messageId: "web" }] },
    { filename: page, code: "import { x } from '@/app/routes';", errors: [{ messageId: "app" }] },
    { filename: page, code: "import { App } from '@/app';", errors: [{ messageId: "app" }] },
    { filename: shared, code: "import { x } from '@/features/billing/queries';", errors: [{ messageId: "shared" }] },
    { filename: lib, code: "import { x } from '../features/billing/testing';", errors: [{ messageId: "shared" }] },
  ],
});
