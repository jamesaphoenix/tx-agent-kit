import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./no-unvalidated-fetch.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

new RuleTester({ cwd: root }).run("no-unvalidated-fetch", rule, {
  valid: [
    // Static string literal URL
    {
      filename: at("apps/api/src/routes/health.ts"),
      code: 'export const ping = () => fetch("https://api.example.com/health");',
    },
    // Fixed-origin template literal (host cannot be controlled)
    {
      filename: at("packages/application/src/workflows/email-jobs.ts"),
      code: 'export const send = (id: string) => fetch(`https://api.resend.com/emails/${id}`);',
    },
    // Validated URL helper call or const initialized from one
    {
      filename: at("apps/worker/src/dispatch.ts"),
      code: "export const call = (raw: string) => { const url = validateExternalUrl(raw); return fetch(url); };",
    },
    {
      filename: at("packages/domains/billing/src/payments.ts"),
      code: "export const call = (raw: string) => fetch(assertSafeUrl(raw));",
    },
    // Request instance or Request-typed parameter
    {
      filename: at("apps/api/src/routes/auth.ts"),
      code: "export const forward = (request: Request) => fetch(request);",
    },
    {
      filename: at("apps/api/src/routes/auth.ts"),
      code: 'export const send = () => fetch(new Request("https://api.example.com/ok"));',
    },
    // Frontend and tests are outside server SSRF scope
    {
      filename: at("apps/web/src/lib/app-client.ts"),
      code: "export const get = (url: string) => fetch(url);",
    },
    {
      filename: at("apps/api/src/routes/health.test.ts"),
      code: "export const get = (url: string) => fetch(url);",
    },
  ],
  invalid: [
    // Dynamic identifier
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: "export const proxy = (targetUrl: string) => fetch(targetUrl);",
      errors: [{ messageId: "unvalidatedFetch" }],
    },
    // globalThis.fetch with dynamic expression
    {
      filename: at("packages/application/src/workflows/webhook.ts"),
      code: "export const notify = (hook: { url: string }) => globalThis.fetch(hook.url);",
      errors: [{ messageId: "unvalidatedFetch" }],
    },
    // Template literal with dynamic origin
    {
      filename: at("packages/domains/email/src/service.ts"),
      code: "export const probe = (host: string) => fetch(`https://${host}/status`);",
      errors: [{ messageId: "unvalidatedFetch" }],
    },
    // Dynamic concatenation
    {
      filename: at("apps/worker/src/activities.ts"),
      code: 'export const call = (base: string) => fetch(base + "/v1");',
      errors: [{ messageId: "unvalidatedFetch" }],
    },
  ],
});
