import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./effect-ui.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const uiPage = resolve(root, "apps/web/src/pages/dashboard.ts");
const edgeClient = resolve(root, "apps/web/src/lib/edge-client.ts");
const authClient = resolve(root, "apps/web/src/lib/auth-client.ts");
const uiTest = resolve(root, "apps/web/src/pages/dashboard.test.ts");

new RuleTester({ cwd: root }).run("effect-ui", rule, {
  valid: [
    {
      filename: uiPage,
      code: `
        import { Effect } from "effect";
        import * as UI from "effect/ui";
        import { EdgeApi } from "@tx-agent-kit/application/api";
        export const view = UI;
      `,
    },
    {
      filename: edgeClient,
      code: "export const send = (url: string) => fetch(url);",
    },
    {
      filename: authClient,
      code: "export const login = (url: string) => globalThis.fetch(url);",
    },
    {
      filename: uiTest,
      code: "export const probe = () => fetch('/api/health');",
    },
    {
      filename: resolve(root, "apps/api/src/index.ts"),
      code: "import React from 'react'; fetch('/x');",
    },
  ],
  invalid: [
    ...[
      "import React from 'react';",
      "import { createRoot } from 'react-dom/client';",
      "import { useQuery } from '@tanstack/react-query';",
      "import { useNavigate } from 'react-router';",
      "import { Link } from 'react-router-dom';",
      "import { useListContext } from 'ra-core';",
      "import { http } from 'msw';",
      "import { faker } from '@faker-js/faker';",
    ].map((code) => ({
      filename: uiPage,
      code,
      errors: [{ messageId: "legacyImport" }],
    })),
    {
      filename: uiTest,
      code: "import { setupServer } from 'msw/node';",
      errors: [{ messageId: "legacyImport" }],
    },
    {
      filename: uiPage,
      code: "const res = fetch('/api/organizations');",
      errors: [{ messageId: "rawFetch" }],
    },
    {
      filename: uiPage,
      code: "const res = window.fetch('/api/organizations');",
      errors: [{ messageId: "rawFetch" }],
    },
  ],
});
