import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./operation-policy.mjs";
RuleTester.describe = describe;
RuleTester.it = it;
const prefix =
  "import {op as operation} from '../operation'; operation('id','command','GET','/api',input,output,handler,";
const valid =
  "{effects:{readOnly:true,billable:false,destructive:false,idempotent:true}}";
new RuleTester({ cwd: process.cwd() }).run("operation-policy", rule, {
  valid: [
    prefix + valid + ");",
    prefix +
      valid.replace("}}", "},surfaces:{mcp:'Provider protocol only'}}") +
      ");",
  ].map((code) => ({
    filename: resolve("packages/application/src/operations/fixture.ts"),
    code,
  })),
  invalid: [
    prefix + "{});",
    prefix + "options);",
    prefix + valid.replace("}}", "},surfaces:{mcp:''}}") + ");",
    prefix + valid.replace("billable:false,", "") + ");",
  ].map((code) => ({
    filename: resolve("packages/application/src/operations/fixture.ts"),
    code,
    errors: 1,
  })),
});
