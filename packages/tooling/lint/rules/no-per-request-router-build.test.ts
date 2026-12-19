import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./no-per-request-router-build.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const apiEntry = resolve(root, "apps/api/src/index.ts");

new RuleTester({ cwd: root }).run("no-per-request-router-build", rule, {
  valid: [
    {
      filename: apiEntry,
      code: `
        import { HttpApiBuilder } from "effect/http-api";
        import { HttpRouter } from "effect/http";
        const { handler } = HttpApiBuilder.toWebHandler(ApiLive);
        const router = HttpRouter.empty;
        export default {
          async fetch(request: Request) {
            return handler(request);
          },
        };
      `,
    },
    {
      filename: resolve(root, "apps/api/src/index.test.ts"),
      code: `
        export default {
          async fetch(request: Request) {
            return HttpApiBuilder.toWebHandler(ApiLive).handler(request);
          },
        };
      `,
    },
  ],
  invalid: [
    {
      filename: apiEntry,
      code: `
        import { HttpApiBuilder } from "effect/http-api";
        export default {
          async fetch(request: Request) {
            const { handler } = HttpApiBuilder.toWebHandler(ApiLive);
            return handler(request);
          },
        };
      `,
      errors: [{ messageId: "perRequest" }],
    },
    {
      filename: apiEntry,
      code: `
        import { HttpRouter } from "effect/http";
        export default {
          fetch(request: Request) {
            const router = HttpRouter.empty;
            return HttpRouter.toWebHandler(router).handler(request);
          },
        };
      `,
      errors: [{ messageId: "perRequest" }, { messageId: "perRequest" }],
    },
    {
      filename: apiEntry,
      code: `
        import { HttpApiBuilder as Builder } from "effect/http-api";
        class ApiWorker {
          async fetch(request: Request) {
            const layer = Builder.layer(EdgeApi);
            return new Response(String(layer));
          }
        }
      `,
      errors: [{ messageId: "perRequest" }],
    },
  ],
});
