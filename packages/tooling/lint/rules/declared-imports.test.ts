import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./declared-imports.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const file = (path: string) => resolve(root, path);

new RuleTester({ cwd: root }).run("declared-imports", rule, {
  valid: [
    { filename: file("apps/api/src/server.ts"), code: "import { Effect } from 'effect';" },
    { filename: file("apps/api/src/server.ts"), code: "import { Layer } from 'effect/Layer';" },
    { filename: file("apps/api/src/server.ts"), code: "import { createServer } from 'node:http';" },
    { filename: file("apps/api/src/server.ts"), code: "import { route } from './router';" },
    // The web app is bundled, so a development dependency does not have to exist in production.
    { filename: file("apps/web/src/main.ts"), code: "import('@effect/ui-devtools');" },
    { filename: file("apps/web/src/main.ts"), code: "import { app } from '@/app/app';" },
    // Tests use the tools of the root package.json.
    { filename: file("apps/api/src/index.test.ts"), code: "import { it } from 'vitest';" },
    {
      filename: file("packages/domains/credits/src/testing.ts"),
      code: "import { seed } from '@tx-agent-kit/testing';",
    },
    { filename: file("scripts/dev.ts"), code: "import { Effect } from 'effect';" },
  ],
  invalid: [
    {
      filename: file("apps/api/src/server.ts"),
      code: "import lucide from 'lucide';",
      errors: [{ messageId: "undeclared" }],
    },
    {
      filename: file("apps/worker/src/index.ts"),
      code: "export { credits } from '@domains/credits/service';",
      errors: [{ messageId: "undeclared" }],
    },
    {
      filename: file("packages/domains/credits/src/service.ts"),
      code: "const vitest = import('vitest');",
      errors: [{ messageId: "undeclared" }],
    },
  ],
});
