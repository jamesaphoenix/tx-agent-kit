import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./effect-core.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const service = resolve(root, "packages/domains/notes/src/service.ts");

new RuleTester({ cwd: root }).run("effect-core", rule, {
  valid: [
    {
      filename: service,
      code: "const save = () => Effect.fail(failure('invalid', 'bad'));",
    },
    {
      filename: service,
      code: "const task = Effect.gen(function* () { yield* program; });",
    },
    {
      filename: service,
      code: "const cb = Effect.callback((resume) => resume(Effect.succeed(1)));",
    },
    {
      filename: service,
      code: "const text = 'throw new Error(); Promise<any>; async; new Promise';",
    },
    {
      filename: resolve(root, "packages/application/src/platform/context.ts"),
      code: "export { run } from '@tx-agent-kit/runtime';",
    },
    {
      filename: resolve(root, "apps/api/src/index.ts"),
      code: "const run = async () => { throw new Error('bad'); }; const p = new Promise((r) => r(1));",
    },
    {
      filename: resolve(root, "packages/application/src/platform/auth.ts"),
      code: "const run = async () => Effect.runPromise(program);",
    },
    {
      filename: resolve(
        root,
        "packages/domains/notes/src/service.integration.test.ts",
      ),
      code: "const test = async () => Effect.runPromise(program);",
    },
  ],
  invalid: [
    "throw new Error('bad');",
    "throw failure('invalid','bad');",
    "const save = async () => {};",
    "async function save() {}",
    "class Service { async save() {} }",
    "Effect.runPromise(program);",
    "Effect['runSync'](program);",
    "import { Effect as Fx } from 'effect'; Fx.runPromise(program);",
    "import * as Fx from 'effect/Effect'; Fx.runSync(program);",
    "import { runPromise as execute } from 'effect/Effect'; execute(program);",
    "import { run } from '@tx-agent-kit/runtime'; run(program);",
    "import { run as exec } from '@tx-agent-kit/runtime'; exec(program);",
    "import * as Runtime from '@tx-agent-kit/runtime'; Runtime.run(program);",
    "const p = new Promise((resolve) => resolve(1));",
    "const p = new globalThis.Promise((resolve) => resolve(1));",
  ].map((code) => ({ filename: service, code, errors: 1 })),
});
