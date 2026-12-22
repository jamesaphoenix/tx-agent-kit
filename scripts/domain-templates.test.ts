import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  domainApiTest,
  domainExtensions,
  domainPackageJson,
  domainSchemaSource,
  registerDomainTables,
  wireDomainIntoApi,
  wireDomainIntoApiServer,
} from "./domain-templates";

describe("domain-templates", () => {
  it("registers schema and ownership in formatted source rather than matching one whitespace layout", () => {
    const source =
      "// tenantSchema = {}\nexport const tenantSchema = {\n ...existing,\n};\nexport const tenantOwnership={existing};";
    const result = registerDomainTables(source, "notes", "notes");
    expect(result).toContain("tenantSchema = {\n  ...notes,");
    expect(result).toContain('tenantOwnership={\n  "notes":notes,');
    expect(result).toContain("...existing");
    expect(() =>
      registerDomainTables("export const tenantSchema = {};", "notes", "notes"),
    ).toThrow();
  });

  it("emits modern Effect 4.2.1 package.json, api.ts, service.ts, and testing.ts templates", () => {
    const Dependencies = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
    const pkg = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          sideEffects: Schema.optionalKey(Schema.Boolean),
          exports: Dependencies,
          dependencies: Dependencies,
          devDependencies: Dependencies,
        }),
      ),
    )(domainPackageJson("fixture-notes"));
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.exports?.["./api"]).toBe("./src/api.ts");
    expect(pkg.exports?.["./schema"]).toBe("./src/schema.ts");
    expect(pkg.exports?.["./testing"]).toBe("./src/testing.ts");
    expect(pkg.dependencies?.effect).toBe("catalog:");
    expect(pkg.dependencies?.["drizzle-orm"]).toBe("catalog:");
    expect(pkg.dependencies?.["@tx-agent-kit/query"]).toBe("workspace:*");
    expect(pkg.dependencies?.["@tx-agent-kit/runtime"]).toBe("workspace:*");
    expect(pkg.devDependencies?.["@tx-agent-kit/testing"]).toBe("workspace:*");

    const fields = [
      { key: "title", type: "text" as const },
      { key: "priority", type: "integer" as const },
      { key: "published", type: "boolean" as const },
    ];
    const schema = domainSchemaSource("fixture_notes", "workspace", fields);
    expect(schema).toContain('workspaceId: text("workspace_id").notNull()');
    expect(schema).toContain('published: integer("published", { mode: "boolean" }).notNull()');

    const ext = domainExtensions(
      "fixture-notes",
      "fixture_notes",
      "FixtureNotes",
      "workspace",
      fields,
    );

    // Browser-safe src/api.ts with pure Schema.Struct + defineListQuery (zero Drizzle runtime imports)
    expect(ext.api).toContain("Schema.Struct");
    expect(ext.api).toContain("defineListQuery");
    expect(ext.api).toContain("Filter.text()");
    expect(ext.api).toContain("Filter.number()");
    expect(ext.api).toContain("Filter.boolean()");
    expect(ext.api).toContain("@tx-agent-kit/runtime/errors");
    expect(ext.api).not.toContain('"@tx-agent-kit/runtime"');
    expect(ext.api).not.toContain("drizzle-orm");
    expect(ext.api).not.toContain("schema.internal");

    // Modern src/service.ts with canonical key, defineTableListQuery, and runListQuery (zero legacy pagination)
    expect(ext.service).toContain(
      '"@tx-agent-kit/fixture-notes/service/FixtureNotesService"',
    );
    expect(ext.service).toContain("defineTableListQuery");
    expect(ext.service).toContain("runListQuery");
    expect(ext.service).toContain("CheckDtoParity");
    expect(ext.service).toContain('from "@tx-agent-kit/query/drizzle"');
    expect(ext.service).not.toContain("PageInput");
    expect(ext.service).not.toContain("pageInput");
    expect(ext.service).not.toContain("pageResult");
    expect(ext.service).not.toContain("decodePageCursor");

    // Modern src/testing.ts backed by makeTableFactory
    expect(ext.factory).toContain(
      'import { makeTableFactory } from "@tx-agent-kit/testing"',
    );
    expect(ext.factory).toContain('required: ["tenantId", "workspaceId"]');
    expect(ext.factory).toContain("export const testFactories");

    // Modern API integration test using ListQuery + PageSchema
    const apiTest = domainApiTest(
      "fixture-notes",
      "FixtureNotes",
      "workspace",
      fields,
    );
    expect(apiTest).toContain("FixtureNotesPageSchema");
    expect(apiTest).toContain("FixtureNotesListQuery.toSearchParams");
    expect(apiTest).toContain("page.items");
    expect(apiTest).toContain("page.hasMore");
    expect(apiTest).not.toContain("Page(");
    // Apps reach domains only through the application package.
    expect(apiTest).not.toContain("@tx-agent-kit/fixture-notes");
  });

  it("wires new domains cleanly into EdgeApi, operationCatalog, and apps/api/src/index.ts", () => {
    const repoRoot = resolve(import.meta.dirname, "..");
    const apiSource = readFileSync(
      resolve(repoRoot, "packages/application/src/api.ts"),
      "utf8",
    );
    const apiServerSource = readFileSync(
      resolve(repoRoot, "apps/api/src/index.ts"),
      "utf8",
    );

    const wiredApi = wireDomainIntoApi(
      apiSource,
      "fixture-notes",
      "fixture_notes",
      "FixtureNotes",
      "workspace",
    );
    expect(wiredApi).toContain('from "@tx-agent-kit/fixture-notes/api"');
    expect(wiredApi).toContain('HttpApiGroup.make("fixture_notes")');
    expect(wiredApi).toContain(
      'HttpApiEndpoint.get("fixture_notes_list", "/api/organizations/:tenantId/workspaces/:workspaceId/fixture-notes"',
    );
    expect(wiredApi).toContain("fixture_notesGroup,\n  // scaffold:api-add");
    expect(wiredApi).toContain(
      'entry("fixture_notes_list", "fixture_notes", "fixture-notes list", "GET", "/api/organizations/:tenantId/workspaces/:workspaceId/fixture-notes", "member", READ)',
    );
    expect(wiredApi).toContain(
      'entry("fixture_notes_remove", "fixture_notes", "fixture-notes remove", "DELETE", "/api/organizations/:tenantId/workspaces/:workspaceId/fixture-notes/:id", "admin", DELETE_OP)',
    );

    const wiredServer = wireDomainIntoApiServer(
      apiServerSource,
      "fixture-notes",
      "fixture_notes",
      "FixtureNotes",
    );
    expect(wiredServer).toContain(
      'import { FixtureNotesListQuery } from "@tx-agent-kit/application/api";',
    );
    expect(wiredServer).toContain(
      'HttpApiBuilder.group(EdgeApi, "fixture_notes"',
    );
    expect(wiredServer).toContain(
      "runAuthedList(operationsById.fixture_notes_list, { ...req.params }, FixtureNotesListQuery)",
    );
    expect(wiredServer).toContain(
      "fixture_notesHandlers,\n  // scaffold:all-handlers",
    );

    expect(() =>
      wireDomainIntoApi("export const EdgeApi = null;", "x", "x", "X", "organization"),
    ).toThrow(/scaffold:api-imports/);
    expect(() =>
      wireDomainIntoApiServer("export default {};", "x", "x", "X"),
    ).toThrow(/scaffold:api-handler-imports/);
  });
});
