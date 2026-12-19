import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./effect-platform-io.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const cliFile = resolve(root, "apps/cli/src/index.ts");
const localRuntimeFile = resolve(root, "packages/local-runtime/src/state.ts");

new RuleTester({ cwd: root }).run("effect-platform-io", rule, {
  valid: [
    {
      filename: cliFile,
      code: `
        import { FileSystem, Path } from "effect";
        import { NodeFileSystem } from "@effect/platform-node";
      `,
    },
    {
      filename: localRuntimeFile,
      code: "import { NodeServices } from '@effect/platform-node';",
    },
    {
      filename: resolve(root, "apps/cli/src/index.test.ts"),
      code: "import { readFile } from 'node:fs/promises';",
    },
    {
      filename: resolve(root, "scripts/setup.ts"),
      code: "import { execFile } from 'node:child_process';",
    },
  ],
  invalid: [
    {
      filename: cliFile,
      code: "import { readFileSync } from 'node:fs';",
      errors: [{ messageId: "platformIo" }],
    },
    {
      filename: cliFile,
      code: "import { readFile } from 'node:fs/promises';",
      errors: [{ messageId: "platformIo" }],
    },
    {
      filename: localRuntimeFile,
      code: "import { spawn } from 'node:child_process';",
      errors: [{ messageId: "platformIo" }],
    },
    {
      filename: localRuntimeFile,
      code: "const cp = import('child_process');",
      errors: [{ messageId: "platformIo" }],
    },
    {
      filename: cliFile,
      code: "const fs = require('fs');",
      errors: [{ messageId: "platformIo" }],
    },
  ],
});
