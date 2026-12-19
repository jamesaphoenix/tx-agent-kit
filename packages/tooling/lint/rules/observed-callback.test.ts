import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./observed-callback.mjs";
RuleTester.describe = describe;
RuleTester.it = it;
new RuleTester({ cwd: process.cwd() }).run("observed-callback", rule, {
  valid: [
    "import { observedCallback } from '@tx-agent-kit/runtime'; observedCallback('vendor', env, trace, () => fetch(url));",
    "import { run, observe } from '@tx-agent-kit/runtime'; run(observe(program, 'workflow', env, trace));",
  ].map((code) => ({ filename: resolve("apps/worker/src/fixture.ts"), code })),
  invalid: [
    "import { observedCallback, run } from '@tx-agent-kit/runtime'; observedCallback('workflow', env, trace, () => run(program));",
    "import { observedCallback as observePromise, run as execute } from '@tx-agent-kit/runtime'; observePromise('workflow', env, trace, async () => { return execute(program); });",
    "import { observedCallback } from '@tx-agent-kit/runtime'; import { Effect as Fx } from 'effect'; observedCallback('workflow', env, trace, () => Fx.runPromise(program));",
  ].map((code) => ({
    filename: resolve("apps/worker/src/fixture.ts"),
    code,
    errors: 1,
  })),
});
