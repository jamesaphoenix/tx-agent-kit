import ts from "typescript";

export interface DomainField {
  key: string;
  type: "text" | "integer" | "boolean";
}

export type DomainScope = "organization" | "workspace";

function filterFactoryFor(type: DomainField["type"]): string {
  if (type === "text") return "Filter.text()";
  if (type === "boolean") return "Filter.boolean()";
  return "Filter.number()";
}

function schemaTypeFor(type: DomainField["type"]): string {
  if (type === "text") return "Schema.String";
  if (type === "boolean") return "Schema.Boolean";
  return "Schema.Int";
}

export function domainPackageJson(name: string): string {
  return JSON.stringify(
    {
      name: `@tx-agent-kit/${name}`,
      private: true,
      version: "0.1.0",
      type: "module",
      sideEffects: false,
      scripts: { cli: "pnpm -w cli" },
      exports: {
        ".": "./src/index.ts",
        "./api": "./src/api.ts",
        "./schema": "./src/schema.ts",
        "./testing": "./src/testing.ts",
      },
      dependencies: {
        effect: "catalog:",
        "drizzle-orm": "catalog:",
        "@tx-agent-kit/query": "workspace:*",
        "@tx-agent-kit/runtime": "workspace:*",
      },
      devDependencies: {
        "@tx-agent-kit/testing": "workspace:*",
      },
    },
    null,
    2,
  );
}

export function domainSchemaSource(
  id: string,
  scope: DomainScope,
  fields: readonly DomainField[],
): string {
  const columns = [
    '  id: text("id").primaryKey(),',
    '  tenantId: text("tenant_id").notNull(),',
    ...(scope === "workspace"
      ? ['  workspaceId: text("workspace_id").notNull(),']
      : []),
    '  createdAt: integer("created_at").notNull(),',
    ...fields.map((field) => {
      if (field.type === "text") {
        return `  ${field.key}: text(${JSON.stringify(field.key)}).notNull(),`;
      }
      if (field.type === "boolean") {
        return `  ${field.key}: boolean(${JSON.stringify(field.key)}).notNull(),`;
      }
      return `  ${field.key}: integer(${JSON.stringify(field.key)}).notNull(),`;
    }),
  ];

  const helpers = [
    ...(fields.some((field) => field.type === "boolean") ? ["boolean"] : []),
    "index",
    "integer",
    "table",
    "text",
  ];
  return `import { ${helpers.join(", ")} } from "@tx-agent-kit/runtime/schema";

export const ${id} = table(
  ${JSON.stringify(id)},
  {
${columns.join("\n")}
  },
  (t) => [index(${JSON.stringify(`${id}_tenant`)}).on(t.tenantId, t.createdAt)],
);

export const tenantTables = { ${id} };`;
}

export function domainApiSource(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
): string {
  const rowFields = [
    "  id: Schema.String,",
    "  tenantId: Schema.String,",
    ...(scope === "workspace" ? ["  workspaceId: Schema.String,"] : []),
    "  createdAt: Schema.Int,",
    ...fields.map((field) => `  ${field.key}: ${schemaTypeFor(field.type)},`),
  ];
  const createFields = fields
    .map((field) => `  ${field.key}: ${schemaTypeFor(field.type)},`)
    .join("\n");
  const updateFields = fields
    .map(
      (field) =>
        `  ${field.key}: Schema.optional(Create${typeName}.fields.${field.key}),`,
    )
    .join("\n");
  const filterDefs = fields
    .map((field) => `    ${field.key}: ${filterFactoryFor(field.type)},`)
    .join("\n");

  return `import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const ${typeName}Schema = Schema.Struct({
${rowFields.join("\n")}
});
export type ${typeName}Record = typeof ${typeName}Schema.Type;
export const ${typeName}Row = ${typeName}Schema;

export const Create${typeName} = Schema.Struct({
${createFields}
});

export const Update${typeName} = Schema.Struct({
${updateFields}
}).pipe(Schema.check(Schema.isMinProperties(1)));

export const ${typeName}ListQuery = defineListQuery({
  name: ${JSON.stringify(`${name}.${id}`)},
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
${filterDefs}
  },
});

export const ${typeName}PageSchema = ${typeName}ListQuery.PageSchema(
  ${typeName}Schema,
);

export const ${typeName}Errors = AppHttpErrors;`;
}

export function domainServiceSource(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
): string {
  const workspace = scope === "workspace";
  const scopeArg = workspace ? "workspaceId: string, " : "";
  const scopeValues = workspace ? "\n              workspaceId," : "";
  const whereClause = workspace
    ? `, eq(${id}.workspaceId, workspaceId)`
    : "";
  const scopeKeyExpr = workspace
    ? "`tenant:${tenantId}:workspace:${workspaceId}`"
    : "`tenant:${tenantId}`";
  const tableFilterDefs = fields
    .map(
      (field) =>
        `    ${field.key}: { column: ${id}.${field.key}, filter: ${filterFactoryFor(field.type)} },`,
    )
    .join("\n");

  return `import { Context, Effect, Layer, Schema } from "effect";
import { and, eq } from "drizzle-orm";
import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { ${id} } from "./schema";
import {
  Create${typeName},
  ${typeName}ListQuery,
  Update${typeName},
  type ${typeName}Record,
} from "./api";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _${id}DtoParity: CheckDtoParity<
  ${typeName}Record,
  typeof ${id}.$inferSelect
> = [true, true];
void _${id}DtoParity;

const ${typeName}TableQuery = defineTableListQuery(${id}, {
  name: ${typeName}ListQuery.name,
  id: ${id}.id,
  defaultSort: ${typeName}ListQuery.defaultSort,
  sortable: {
    createdAt: ${id}.createdAt,
    id: ${id}.id,
  },
  filters: {
${tableFilterDefs}
  },
});

export class ${typeName}Service extends Context.Service<${typeName}Service>()(
  ${JSON.stringify(`@tx-agent-kit/${name}/service/${typeName}Service`)},
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      return {
        list: (
          ${scopeArg}input: ListQueryInput<typeof ${typeName}ListQuery> = {},
        ) =>
          runListQuery(db, ${id}, ${typeName}TableQuery, input, {
            scopeKey: ${scopeKeyExpr},
            where: [eq(${id}.tenantId, tenantId)${whereClause}],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        get: (${scopeArg}resourceId: string) =>
          attempt(() =>
            db
              .select()
              .from(${id})
              .where(
                and(
                  eq(${id}.tenantId, tenantId),
                  eq(${id}.id, resourceId)${whereClause},
                ),
              )
              .limit(1),
          ).pipe(
            Effect.flatMap((rows) =>
              required(rows[0], ${JSON.stringify(`${typeName} not found.`)}),
            ),
          ),
        create: (${scopeArg}input: typeof Create${typeName}.Type) =>
          attempt(() =>
            db
              .insert(${id})
              .values({
                id: crypto.randomUUID(),
                tenantId,${scopeValues}
                createdAt: Date.now(),
                ...input,
              })
              .returning(),
          ).pipe(
            Effect.flatMap((rows) =>
              required(
                rows[0],
                ${JSON.stringify(`${typeName} was not created.`)},
              ),
            ),
          ),
        update: (
          ${scopeArg}resourceId: string,
          input: typeof Update${typeName}.Type,
        ) =>
          Effect.gen(function* () {
            const patch = yield* Schema.decodeUnknownEffect(Update${typeName})(
              input,
            ).pipe(
              Effect.mapError((error) => failure("invalid", error.message)),
            );
            const [row] = yield* attempt(() =>
              db
                .update(${id})
                .set(patch)
                .where(
                  and(
                    eq(${id}.tenantId, tenantId),
                    eq(${id}.id, resourceId)${whereClause},
                  ),
                )
                .returning(),
            );
            return yield* required(
              row,
              ${JSON.stringify(`${typeName} not found.`)},
            );
          }),
        remove: (${scopeArg}resourceId: string) =>
          attempt(() =>
            db
              .delete(${id})
              .where(
                and(
                  eq(${id}.tenantId, tenantId),
                  eq(${id}.id, resourceId)${whereClause},
                ),
              )
              .returning(),
          ).pipe(
            Effect.flatMap((rows) =>
              required(rows[0], ${JSON.stringify(`${typeName} not found.`)}),
            ),
          ),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}`;
}

export function domainTestingSource(
  id: string,
  typeName: string,
  scope: DomainScope,
): string {
  const requiredCols =
    scope === "workspace" ? '["tenantId", "workspaceId"]' : '["tenantId"]';

  return `// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { ${id} } from "./schema";

export const ${id}Factory = makeTableFactory(${id}, {
  required: ${requiredCols},
});

export const create${typeName}Factory = ${id}Factory.buildInsert;

export const testFactories = {
  ${JSON.stringify(id)}: create${typeName}Factory,
};`;
}

export function domainExtensions(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
) {
  const api = domainApiSource(name, id, typeName, scope, fields);
  const service = domainServiceSource(name, id, typeName, scope, fields);
  const factory = domainTestingSource(id, typeName, scope);
  const resource = `export const ${id}Resource = {
  name: ${JSON.stringify(name)},
  label: ${JSON.stringify(typeName)},
  scope: ${JSON.stringify(scope)},
  fields: ${JSON.stringify(fields.map((f) => ({ name: f.key, type: f.type })))},
  operations: {
    list: ${JSON.stringify(`${id}_list`)},
    get: ${JSON.stringify(`${id}_get`)},
    create: ${JSON.stringify(`${id}_create`)},
    update: ${JSON.stringify(`${id}_update`)},
    remove: ${JSON.stringify(`${id}_remove`)},
  },
} as const;\n`;
  return { api, service, factory, resource };
}

/** Register tables structurally, independent of formatting or comments. */
export function registerDomainTables(
  source: string,
  id: string,
  name: string,
): string {
  const file = ts.createSourceFile(
    "tenant.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const edits: { offset: number; text: string }[] = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        !declaration.initializer ||
        !ts.isObjectLiteralExpression(declaration.initializer)
      )
        continue;
      const key = declaration.name.text;
      if (!["tenantSchema", "tenantOwnership"].includes(key)) continue;
      edits.push({
        offset: declaration.initializer.getStart(file) + 1,
        text: `\n  ${key === "tenantSchema" ? `...${id}` : `${JSON.stringify(name)}:${id}`},`,
      });
    }
  }
  if (edits.length !== 2)
    throw new Error(
      "Expected tenantSchema and tenantOwnership object registrations",
    );
  return edits
    .sort((a, b) => b.offset - a.offset)
    .reduce(
      (text, edit) =>
        text.slice(0, edit.offset) + edit.text + text.slice(edit.offset),
      source,
    );
}

export function wireDomainIntoApi(
  source: string,
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
): string {
  const markers = [
    "// scaffold:api-imports",
    "// scaffold:api-groups",
    "// scaffold:api-add",
    "// scaffold:catalog",
  ];
  for (const marker of markers) {
    if (!source.includes(marker)) {
      throw new Error(`Missing ${marker} in packages/application/src/api.ts`);
    }
  }
  const route = `/api/organizations/:tenantId/${scope === "workspace" ? "workspaces/:workspaceId/" : ""}${name}`;
  const listParams =
    scope === "workspace"
      ? "{ tenantId: ApiId, workspaceId: ApiId }"
      : "tenantParams";
  const itemParams =
    scope === "workspace"
      ? "{ tenantId: ApiId, workspaceId: ApiId, id: ApiId }"
      : "resourceParams";
  const importSnippet = `import {
  Create${typeName},
  ${typeName}ListQuery,
  ${typeName}PageSchema,
  ${typeName}Row,
  Update${typeName},
} from "@tx-agent-kit/${name}/api";
export { ${typeName}ListQuery, ${typeName}PageSchema, ${typeName}Row };
// scaffold:api-imports`;
  const groupSnippet = `const ${id}Group = HttpApiGroup.make("${id}")
  .add(
    HttpApiEndpoint.get("${id}_list", "${route}", {
      params: ${listParams},
      success: ${typeName}PageSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.get("${id}_get", "${route}/:id", {
      params: ${itemParams},
      success: ${typeName}Row,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("${id}_create", "${route}", {
      params: ${listParams},
      payload: Create${typeName},
      success: ${typeName}Row,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.patch("${id}_update", "${route}/:id", {
      params: ${itemParams},
      payload: Update${typeName},
      success: ${typeName}Row,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.delete("${id}_remove", "${route}/:id", {
      params: ${itemParams},
      success: ${typeName}Row,
      error: errors,
    }),
  )
  .middleware(Authentication);

// scaffold:api-groups`;
  const catalogSnippet = `  // ${id}
  entry("${id}_list", "${id}", "${name} list", "GET", "${route}", "member", READ),
  entry("${id}_get", "${id}", "${name} get", "GET", "${route}/:id", "member", READ),
  entry("${id}_create", "${id}", "${name} create", "POST", "${route}", "admin", WRITE),
  entry("${id}_update", "${id}", "${name} update", "PATCH", "${route}/:id", "admin", WRITE),
  entry("${id}_remove", "${id}", "${name} remove", "DELETE", "${route}/:id", "admin", DELETE_OP),
  // scaffold:catalog`;

  return source
    .replace("// scaffold:api-imports", importSnippet)
    .replace("// scaffold:api-groups", groupSnippet)
    .replace("// scaffold:api-add", `${id}Group,\n  // scaffold:api-add`)
    .replace("  // scaffold:catalog", catalogSnippet);
}

export function wireDomainIntoApiServer(
  source: string,
  name: string,
  id: string,
  typeName: string,
): string {
  const markers = [
    "// scaffold:api-handler-imports",
    "// scaffold:api-handlers",
    "// scaffold:all-handlers",
  ];
  for (const marker of markers) {
    if (!source.includes(marker)) {
      throw new Error(`Missing ${marker} in apps/api/src/index.ts`);
    }
  }
  const importSnippet = `import { ${typeName}ListQuery } from "@tx-agent-kit/application/api";
// scaffold:api-handler-imports`;
  const handlerSnippet = `const ${id}Handlers = HttpApiBuilder.group(EdgeApi, "${id}", (handlers) =>
  handlers
    .handle("${id}_list", (req) =>
      runAuthedList(operationsById.${id}_list, { ...req.params }, ${typeName}ListQuery),
    )
    .handle("${id}_get", (req) =>
      runAuthed(operationsById.${id}_get, { ...req.params }),
    )
    .handle("${id}_create", (req) =>
      runAuthed(operationsById.${id}_create, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("${id}_update", (req) =>
      runAuthed(operationsById.${id}_update, {
        ...req.params,
        ...req.payload,
      }),
    )
    .handle("${id}_remove", (req) =>
      runAuthed(operationsById.${id}_remove, { ...req.params }),
    ),
);

// scaffold:api-handlers`;
  return source
    .replace("// scaffold:api-handler-imports", importSnippet)
    .replace("// scaffold:api-handlers", handlerSnippet)
    .replace(
      "// scaffold:all-handlers",
      `${id}Handlers,\n  // scaffold:all-handlers`,
    );
}

export function domainApiTest(
  name: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
) {
  const fixture = Object.fromEntries(
    fields.map((field) => [
      field.key,
      field.type === "text" ? "example" : field.type === "boolean" ? true : 1,
    ]),
  );
  const filterEntries = Object.fromEntries(
    fields.map((field) => [
      field.key,
      {
        eq:
          field.type === "text"
            ? "example"
            : field.type === "boolean"
              ? true
              : 1,
      },
    ]),
  );
  return `import { assert, expect, it } from "vitest";
import { Schema } from "effect";
import { env } from "@tx-agent-kit/runtime/testing";
import { run, type JsonObject } from "@tx-agent-kit/runtime";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import {
  ${typeName}ListQuery,
  ${typeName}PageSchema,
  ${typeName}Row,
} from "@tx-agent-kit/application/api";
import { createApiFetchHandler } from "./index";

it(${JSON.stringify(`${name}: HTTP CRUD forwards typed filters and scope-bound cursor pages`)}, async () => {
  const fixture = await run(
    createTenantScenario(env, { email: crypto.randomUUID() + "@example.test" }),
  );
  const fetchApi = createApiFetchHandler(env);
  const path =
    "/api/organizations/" +
    fixture.organization.id +
    ${scope === "workspace" ? '"/workspaces/" + fixture.workspaces[0].id +' : ""}
    ${JSON.stringify(`/${name}`)};
  const call = async (method: string, suffix = "", body?: JsonObject) =>
    fetchApi(
      new Request("http://127.0.0.1:4000" + path + suffix, {
        method,
        headers: {
          ...Object.fromEntries(fixture.actor.headers),
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );

  for (let index = 0; index < 3; index++) {
    expect((await call("POST", "", ${JSON.stringify(fixture)})).status).toBe(200);
  }

  const query =
    "?" +
    ${typeName}ListQuery.toSearchParams({
      limit: 1,
      sortBy: "id",
      sortOrder: "asc",
      filters: ${JSON.stringify(filterEntries)},
    }).toString();

  const response = await call("GET", query);
  expect(response.status).toBe(200);
  const page = Schema.decodeUnknownSync(${typeName}PageSchema)(
    await response.json(),
  );
  expect(page.items).toHaveLength(1);
  expect(page.hasMore).toBe(true);
  const cursor = page.nextCursor;
  assert(cursor !== null, "a full first page carries a next cursor");

  const nextResponse = await call(
    "GET",
    query + "&cursor=" + encodeURIComponent(cursor),
  );
  expect(nextResponse.status).toBe(200);
  const next = Schema.decodeUnknownSync(${typeName}PageSchema)(
    await nextResponse.json(),
  );
  expect(next.items[0].id).not.toBe(page.items[0].id);

  expect((await call("GET", "?limit=101")).status).toBe(400);
  expect((await call("GET", query + "&cursor=invalid")).status).toBe(400);

  const one = await call("GET", "/" + page.items[0].id);
  expect(one.status).toBe(200);
  expect(Schema.decodeUnknownSync(${typeName}Row)(await one.json()).id).toBe(
    page.items[0].id,
  );
});`;
}
