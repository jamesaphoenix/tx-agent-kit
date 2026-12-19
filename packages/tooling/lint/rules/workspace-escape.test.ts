import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./workspace-escape.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();

new RuleTester({ cwd: root }).run("workspace-escape", rule, {
  valid: [
    {
      filename: resolve(root, "apps/cli/src/local.ts"),
      code: "import { activeRuntime } from './runtime';",
    },
    {
      filename: resolve(root, "apps/cli/src/local.ts"),
      code: "import { readWorktreeContext } from '@tx-agent-kit/local-runtime';",
    },
    {
      // Repo-root config files are not another workspace package
      filename: resolve(root, "packages/config/src/index.ts"),
      code: "export { project } from '../../../project.config.ts';",
    },
    {
      filename: resolve(root, "apps/web/src/lib/testing/render.tsx"),
      code: "import { Toaster } from '../../components/ui/sonner';",
    },
  ],
  invalid: [
    {
      filename: resolve(root, "apps/cli/src/local.ts"),
      code: "import { readWorktreeContext } from '../../../scripts/worktree/context';",
      errors: [{ messageId: "escape" }],
    },
    {
      filename: resolve(root, "apps/cli/src/jobs.ts"),
      code: "const wf = import('../../worker/src/workflow-id');",
      errors: [{ messageId: "escape" }],
    },
    {
      filename: resolve(root, "scripts/dev.ts"),
      code: "import { activeRuntime } from '../apps/cli/src/runtime';",
      errors: [{ messageId: "escape" }],
    },
    {
      filename: resolve(root, "scripts/worktree/storage-handler.ts"),
      code: "import { decode } from '../../packages/runtime/src/storage-wire';",
      errors: [{ messageId: "escape" }],
    },
    {
      filename: resolve(root, "apps/api/src/index.ts"),
      code: "import { workflow } from '../../worker/src/workflows/index';",
      errors: [{ messageId: "escape" }],
    },
    {
      filename: resolve(root, "packages/application/src/operations/notes.ts"),
      code: "import { Notes } from '../../../domains/notes/src/service';",
      errors: [{ messageId: "escape" }],
    },
  ],
});
