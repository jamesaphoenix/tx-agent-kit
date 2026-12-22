import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./operation-policy.mjs";
RuleTester.describe = describe;
RuleTester.it = it;

const declare = (helper: string, definition: string) => ({
  filename: resolve("packages/application/src/features/fixture/contract.ts"),
  code: `import {${helper} as declare} from '../../platform/contract'; declare('GET',${definition});`,
});
const helpers = [
  "contract",
  "listContract",
  "bodyContract",
  "rootContract",
  "rootListContract",
  "rootQueryContract",
  "rootBodyContract",
];

new RuleTester({ cwd: process.cwd() }).run("operation-policy", rule, {
  valid: helpers.flatMap((helper) => [
    declare(helper, "{effects:READ}"),
    declare(helper, "{effects:READ,surfaces:{mcp:'Provider protocol only'}}"),
  ]),
  invalid: helpers.flatMap((helper) => [
    { ...declare(helper, "{effects:READ,surfaces:{mcp:''}}"), errors: 1 },
    { ...declare(helper, "{effects:READ,surfaces:excluded}"), errors: 1 },
    { ...declare(helper, "definition"), errors: 1 },
  ]),
});
