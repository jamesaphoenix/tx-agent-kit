import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./max-imports.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

const imports = (count: number) =>
  Array.from({ length: count }, (_, i) => `import { v${i} } from "./m${i}";`).join("\n");

new RuleTester({ cwd: root }).run("max-imports", rule, {
  valid: [
    // 25 imports in a regular module
    {
      filename: at("apps/web/src/app/app.ts"),
      code: `${imports(25)}\nexport const x = v0;`,
    },
    // Barrel index.ts is exempt
    {
      filename: at("packages/application/src/index.ts"),
      code: `${imports(30)}\nexport const all = [v0];`,
    },
    // Pure re-export barrel is exempt
    {
      filename: at("packages/application/src/reexports.ts"),
      code: `${imports(30)}\nexport { v0 };`,
    },
    // Scaffold wiring registry is exempt
    {
      filename: at("apps/api/src/api/handlers.ts"),
      code: `${imports(30)}\n// scaffold:api-handler-imports\nexport const all = [v0];`,
    },
    // Test files are exempt
    {
      filename: at("apps/web/src/app/app.test.ts"),
      code: `${imports(30)}\nexport const x = v0;`,
    },
  ],
  invalid: [
    {
      filename: at("apps/web/src/app/app.ts"),
      code: `${imports(26)}\nexport const x = v0;`,
      errors: [{ messageId: "tooManyImports" }],
    },
  ],
});
