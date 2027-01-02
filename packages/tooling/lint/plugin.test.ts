import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { Schema } from "effect";

const decodeJsonObject = Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject));
const decodeJsPlugins = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ jsPlugins: Schema.Array(Schema.String) })),
);
/** The repository's .oxlintrc.json with its plugin paths made absolute, for a fixture copy. */
const fixtureOxlintConfig = async (root: string): Promise<string> => {
  const text = await readFile(join(root, ".oxlintrc.json"), "utf8");
  return JSON.stringify({
    ...decodeJsonObject(text),
    jsPlugins: decodeJsPlugins(text).jsPlugins.map((path) => resolve(root, path)),
  });
};
const decodeOxlintReport = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      diagnostics: Schema.Array(
        Schema.Struct({
          code: Schema.String,
          filename: Schema.String,
          message: Schema.String,
          labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number }) })),
        }),
      ),
    }),
  ),
);

it("loads the configured plugin in real Oxlint and reports named rules at source locations", async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-lint-"));
  try {
    // Type-aware rules resolve the fixture's imports.
    await symlink(join(root, "node_modules"), join(fixture, "node_modules"));
    await mkdir(join(fixture, "packages/domains/notes/src"), {
      recursive: true,
    });
    await mkdir(join(fixture, "apps/web/src"), { recursive: true });
    await mkdir(join(fixture, "apps/api/src"), { recursive: true });
    await mkdir(join(fixture, "packages/application/src/platform"), { recursive: true });
    await writeFile(
      join(fixture, "pnpm-workspace.yaml"),
      "packages:\n  - packages/domains/*\n",
    );
    await writeFile(join(fixture, ".oxlintrc.json"), await fixtureOxlintConfig(root));
    // The API imports `effect` without listing it.
    await writeFile(join(fixture, "apps/api/package.json"), JSON.stringify({ name: "api" }));
    await writeFile(
      join(fixture, "apps/web/package.json"),
      JSON.stringify({ name: "web", dependencies: { "drizzle-orm": "*", effect: "*" } }),
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/service.ts"),
      "// Boundary fixture\nthrow new Error('bad');\nexport type Handler = () => Promise<any>;\nexport const list = (db: { select: () => { from: (t: object) => { offset: (n: number) => object } } }, t: object) => db.select().from(t).offset(10);\nexport const read = (row: object): string => Reflect.get(row, 'id');\n",
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/api.ts"),
      "import { secrets } from './schema.internal'; export { secrets };\n",
    );
    await writeFile(
      join(fixture, "apps/api/src/index.ts"),
      "import { HttpApiBuilder } from 'effect/http-api';\nexport default { async fetch(req: Request) { return HttpApiBuilder.toWebHandler(ApiLive).handler(req); } };\n",
    );
    await writeFile(
      join(fixture, "apps/web/src/page.tsx"),
      "import { drizzle } from 'drizzle-orm/node-postgres'; export { drizzle };\n",
    );
    await writeFile(
      join(fixture, "packages/application/src/platform/operation.ts"),
      "export type Handler = () => Promise<any>;\nexport const raw = (db: { select: () => { from: (t: object) => object } }, t: object) => db.select().from(t);\n",
    );
    // Explicit `any` is banned everywhere, including tests and the auth vendor boundary.
    await writeFile(
      join(fixture, "packages/application/src/platform/auth.ts"),
      "export type VendorInput = any;\n",
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/service.integration.test.ts"),
      "export type FixtureInput = any;\n",
    );
    const require = createRequire(import.meta.url);
    const binary = resolve(
      dirname(require.resolve("oxlint/package.json")),
      "bin/oxlint",
    );
    const result = spawnSync(
      process.execPath,
      [
        binary,
        "apps",
        "packages",
        "--format",
        "json",
        "--quiet",
        "--threads",
        "1",
      ],
      { cwd: fixture, encoding: "utf8", timeout: 20_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(1);
    const output = decodeOxlintReport(result.stdout);
    // The fixture also names values that do not exist, which type-aware rules report as unsafe.
    const unsafe = output.diagnostics.filter((diagnostic) =>
      diagnostic.code.includes("no-unsafe-"),
    );
    expect(output.diagnostics).toHaveLength(11 + unsafe.length);
    // Reflect.get returns a hidden any, which only a type-aware rule can see.
    expect(
      unsafe.filter(
        (diagnostic) =>
          diagnostic.code.includes("no-unsafe-return") &&
          diagnostic.filename.endsWith("service.ts") &&
          diagnostic.labels[0]?.span.line === 5,
      ),
    ).toHaveLength(1);
    expect(
      output.diagnostics.filter((diagnostic) =>
        diagnostic.code.includes("no-explicit-any"),
      ),
    ).toHaveLength(4);
    expect(
      output.diagnostics.some((diagnostic) =>
        diagnostic.code.includes("enforce-drizzle-list-query"),
      ),
    ).toBe(true);
    expect(
      output.diagnostics.some((diagnostic) =>
        diagnostic.code.includes("no-raw-db-outside-domains"),
      ),
    ).toBe(true);
    const core = output.diagnostics.find((diagnostic) =>
      diagnostic.code.includes("effect-core"),
    );
    expect(core?.filename.replaceAll("\\", "/")).toContain(
      "packages/domains/notes/src/service.ts",
    );
    expect(core?.labels[0].span.line).toBe(2);
    expect(
      output.diagnostics.some((diagnostic) =>
        diagnostic.code.includes("import-boundaries"),
      ),
    ).toBe(true);
    expect(
      output.diagnostics.some((diagnostic) =>
        diagnostic.code.includes("api-surface"),
      ),
    ).toBe(true);
    expect(
      output.diagnostics.some((diagnostic) =>
        diagnostic.code.includes("no-per-request-router-build"),
      ),
    ).toBe(true);
    expect(
      output.diagnostics.some((diagnostic) => diagnostic.code.includes("declared-imports")),
    ).toBe(true);
    const nested = spawnSync(
      process.execPath,
      [
        binary,
        "src/page.tsx",
        "--config",
        join(fixture, ".oxlintrc.json"),
        "--format",
        "json",
        "--quiet",
      ],
      { cwd: join(fixture, "apps/web"), encoding: "utf8", timeout: 20_000 },
    );
    expect(nested.status, nested.stderr || nested.stdout).toBe(1);
    expect(JSON.parse(nested.stdout).diagnostics[0].code).toContain(
      "import-boundaries",
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/service.ts"),
      "export const name = 'safe';\n",
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/api.ts"),
      "export const apiName = 'safe';\n",
    );
    await writeFile(
      join(fixture, "apps/api/src/index.ts"),
      "export const ok = true;\n",
    );
    await writeFile(
      join(fixture, "apps/web/src/page.tsx"),
      "import { Effect } from 'effect'; export const name = Effect.succeed('safe');\n",
    );
    await writeFile(
      join(fixture, "packages/application/src/platform/operation.ts"),
      "export type Handler = () => Promise<{ id: string }>;\n",
    );
    await writeFile(
      join(fixture, "packages/application/src/platform/auth.ts"),
      "export type VendorInput = { readonly id: string };\n",
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/service.integration.test.ts"),
      "export type FixtureInput = { readonly id: string };\n",
    );
    const valid = spawnSync(
      process.execPath,
      [binary, "apps", "packages", "--deny-warnings"],
      { cwd: fixture, encoding: "utf8", timeout: 20_000 },
    );
    expect(valid.status, valid.stderr || valid.stdout).toBe(0);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

it("enforces tiered agent-kit/max-file-lines with SOLID/DRY/KISS and subagent guidance", async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-max-lines-"));
  try {
    await mkdir(join(fixture, "packages/domains/notes/src"), { recursive: true });
    await mkdir(join(fixture, "apps/api/src"), { recursive: true });
    await writeFile(
      join(fixture, "pnpm-workspace.yaml"),
      "packages:\n  - packages/domains/*\n",
    );
    await writeFile(join(fixture, ".oxlintrc.json"), await fixtureOxlintConfig(root));
    const lines = (n: number) =>
      Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";

    // 801 code lines in a normal module fails the 800-line module tier
    await writeFile(join(fixture, "packages/domains/notes/src/bloated.ts"), lines(801));
    // 900 code lines in a test file passes the 2,000-line test tier
    await writeFile(join(fixture, "packages/domains/notes/src/ok.test.ts"), lines(900));
    // 900 code lines in a composition root passes the 2,000-line composition tier
    await writeFile(join(fixture, "apps/api/src/index.ts"), lines(900));

    const require = createRequire(import.meta.url);
    const binary = resolve(
      dirname(require.resolve("oxlint/package.json")),
      "bin/oxlint",
    );
    const result = spawnSync(
      process.execPath,
      [binary, "apps", "packages", "--format", "json", "--quiet", "--threads", "1"],
      { cwd: fixture, encoding: "utf8", timeout: 20_000 },
    );
    expect(result.status, result.stderr || result.stdout).toBe(1);
    const output = decodeOxlintReport(result.stdout);
    const maxLineDiags = output.diagnostics.filter((d) =>
      d.code.includes("max-file-lines"),
    );
    expect(maxLineDiags).toHaveLength(1);
    expect(maxLineDiags[0]?.filename).toBe("packages/domains/notes/src/bloated.ts");
    expect(maxLineDiags[0]?.message).toContain("SOLID, DRY, and KISS");
    expect(maxLineDiags[0]?.message).toContain("2-3 subagents");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

it("enforces structural guardrails (thin routes, cognitive complexity, mutable bindings) in real Oxlint", async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-guardrails-"));
  try {
    await symlink(join(root, "node_modules"), join(fixture, "node_modules"));
    await mkdir(join(fixture, "apps/api/src/routes"), { recursive: true });
    await writeFile(
      join(fixture, "pnpm-workspace.yaml"),
      "packages:\n  - apps/*\n",
    );
    await writeFile(
      join(fixture, "apps/api/package.json"),
      JSON.stringify({ name: "api", dependencies: { stripe: "*" } }),
    );
    await writeFile(join(fixture, ".oxlintrc.json"), await fixtureOxlintConfig(root));
    await writeFile(
      join(fixture, "apps/api/src/routes/bad.ts"),
      [
        'import Stripe from "stripe";',
        "export const stripeRef = Stripe;",
        "let leakedRequestState = 0;",
        "export const bump = () => ++leakedRequestState;",
        "export const ssrf = (url: string) => fetch(url);",
        "export function soup() { let a = 1; let b = 2; let c = 3; let d = 4; let e = 5; return a + b + c + d + e; }",
      ].join("\n") + "\n",
    );

    const require = createRequire(import.meta.url);
    const binary = resolve(
      dirname(require.resolve("oxlint/package.json")),
      "bin/oxlint",
    );
    const result = spawnSync(
      process.execPath,
      [binary, "apps", "--format", "json", "--quiet", "--threads", "1"],
      { cwd: fixture, encoding: "utf8", timeout: 20_000 },
    );
    expect(result.status, result.stderr || result.stdout).toBe(1);
    const output = decodeOxlintReport(result.stdout);
    expect(
      output.diagnostics.some((d) => d.code.includes("no-restricted-imports")),
    ).toBe(true);
    expect(
      output.diagnostics.some((d) => d.code.includes("max-mutable-bindings")),
    ).toBe(true);
    expect(
      output.diagnostics.some((d) => d.code.includes("no-module-mutable-state")),
    ).toBe(true);
    expect(
      output.diagnostics.some((d) => d.code.includes("no-unvalidated-fetch")),
    ).toBe(true);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
