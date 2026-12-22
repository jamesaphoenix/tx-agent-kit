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
      name: `@domains/${name}`,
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
  ${JSON.stringify(`@domains/${name}/service/${typeName}Service`)},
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
  return { api, service, factory };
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

const domainRoute = (name: string, scope: DomainScope) =>
  `/api/organizations/:tenantId/${scope === "workspace" ? "workspaces/:workspaceId/" : ""}${name}`;

/** The feature's contract: every endpoint, catalogue entry and MCP tool derives from it. */
export function domainContractSource(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
): string {
  const route = domainRoute(name, scope);
  const workspace = scope === "workspace";
  const collection = workspace ? "workspaceParams" : "tenantParams";
  const item = workspace ? "{ ...workspaceParams, id: ApiId }" : "resourceParams";
  const platform = [
    ...(workspace ? ["ApiId"] : []),
    "bodyContract",
    "contract",
    "DELETE",
    "READ",
    ...(workspace ? [] : ["resourceParams"]),
    "signedInGroup",
    ...(workspace ? ["workspaceParams"] : ["tenantParams"]),
    "WRITE",
  ];
  const definition = (
    action: string,
    path: string,
    access: string,
    effects: string,
    rest: readonly string[],
  ) =>
    [
      `id: "${id}_${action}"`,
      `group: "${id}"`,
      `command: "${name} ${action}"`,
      `path: "${path}"`,
      `access: "${access}"`,
      `effects: ${effects}`,
      ...rest,
    ]
      .map((line) => `  ${line},`)
      .join("\n");

  return `import {
  Create${typeName},
  ${typeName}ListQuery,
  ${typeName}PageSchema,
  ${typeName}Row,
  Update${typeName},
} from "@domains/${name}/api";
import { Schema } from "effect";
import {
${platform.map((line) => `  ${line},`).join("\n")}
} from "../../platform/contract";

const listContract = contract("GET", {
${definition("list", route, "member", "READ", [`params: ${collection}`, `output: ${typeName}PageSchema`])}
});

/** The API reads limit, cursor, sorting and filters from the query string with ${typeName}ListQuery. */
export const list = {
  ...listContract,
  input: Schema.Struct({ ...listContract.params, ...${typeName}ListQuery.InputSchema.fields }),
};

export const get = contract("GET", {
${definition("get", `${route}/:id`, "member", "READ", [`params: ${item}`, `output: ${typeName}Row`])}
});

export const create = bodyContract("POST", {
${definition("create", route, "admin", "WRITE", [`params: ${collection}`, `body: Create${typeName}`, `output: ${typeName}Row`])}
});

export const update = bodyContract("PATCH", {
${definition("update", `${route}/:id`, "admin", "WRITE", [`params: ${item}`, `body: Update${typeName}`, `output: ${typeName}Row`])}
});

export const remove = contract("DELETE", {
${definition("remove", `${route}/:id`, "admin", "DELETE", [`params: ${item}`, `output: ${typeName}Row`])}
});

export const ${id}Contracts = [list, get, create, update, remove] as const;
export const ${id}Group = signedInGroup("${id}", ${id}Contracts);

/** Describes the CRUD screen for this domain. */
export const ${id}Resource = {
  name: ${JSON.stringify(name)},
  label: ${JSON.stringify(typeName)},
  scope: ${JSON.stringify(scope)},
  fields: ${JSON.stringify(fields.map((f) => ({ name: f.key, type: f.type })))},
  operations: {
    list: list.id,
    get: get.id,
    create: create.id,
    update: update.id,
    remove: remove.id,
  },
} as const;`;
}

export function domainOperationsSource(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
  fields: readonly DomainField[],
): string {
  const scoped = (...args: readonly string[]) =>
    [...(scope === "workspace" ? ["i.workspaceId"] : []), ...args].join(", ");
  const createPayload = `{ ${fields.map((f) => `${f.key}: i.${f.key}`).join(", ")} }`;
  const changedField = (key: string) => `i.${key} !== undefined ? { ${key}: i.${key} } : {}`;
  // A lone field needs no wrapping object; lint rejects the redundant spread.
  const updatePayload =
    fields.length === 1
      ? changedField(fields[0].key)
      : `{ ${fields.map((f) => `...(${changedField(f.key)})`).join(", ")} }`;

  return `import { ${typeName}Service } from "@domains/${name}";
import type { DomainError } from "@tx-agent-kit/runtime";
import type { Effect } from "effect";
import { inTenant, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import * as contract from "./contract";

const ${id} = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof ${typeName}Service.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, ${typeName}Service.use(fn), ${typeName}Service.Live);

export const ${id}Operations = {
  ${id}_list: implement(contract.list, (c, i) => ${id}(c, i, (s) => s.list(${scoped("i")}))),
  ${id}_get: implement(contract.get, (c, i) => ${id}(c, i, (s) => s.get(${scoped("i.id")}))),
  ${id}_create: implement(contract.create, (c, i) =>
    ${id}(c, i, (s) => s.create(${scoped(createPayload)})),
  ),
  ${id}_update: implement(contract.update, (c, i) =>
    ${id}(c, i, (s) => s.update(${scoped("i.id", updatePayload)})),
  ),
  ${id}_remove: implement(contract.remove, (c, i) => ${id}(c, i, (s) => s.remove(${scoped("i.id")}))),
};`;
}

/** Add a new feature's contract to the API, the catalogue and the browser-safe exports. */
export function wireDomainIntoApi(
  source: string,
  name: string,
  id: string,
  typeName: string,
): string {
  for (const marker of [
    "// scaffold:api-imports",
    "// scaffold:api-exports",
    "// scaffold:api-groups",
    "// scaffold:api-contracts",
  ])
    if (!source.includes(marker))
      throw new Error(`Missing ${marker} in packages/application/src/api.ts`);
  // Folders have the domain's name, but groups can differ: features/outbox serves the jobs group.
  if (new RegExp(`\\b${id}Contracts\\b`).test(source))
    throw new Error(`The API already has a group called ${id}; choose another domain name`);
  return source
    .replace(
      "// scaffold:api-imports",
      `import { ${id}Contracts, ${id}Group } from "./features/${name}/contract";\n// scaffold:api-imports`,
    )
    .replace(
      "// scaffold:api-exports",
      `export { ${typeName}ListQuery, ${typeName}PageSchema, ${typeName}Row } from "@domains/${name}/api";\n// scaffold:api-exports`,
    )
    .replace("// scaffold:api-groups", `${id}Group,\n  // scaffold:api-groups`)
    .replace("// scaffold:api-contracts", `...${id}Contracts,\n  // scaffold:api-contracts`);
}

/** The API file that connects a new domain's endpoints to its operations. */
export function domainApiHandlers(id: string, typeName: string): string {
  return `import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi, ${typeName}ListQuery } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { fromFilteredList, runAuthed } from "./run-operation";

export const ${id}Handlers = HttpApiBuilder.group(EdgeApi, "${id}", (handlers) =>
  handlers
    .handle("${id}_list", fromFilteredList(operationsById.${id}_list, ${typeName}ListQuery))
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
`;
}

export function wireDomainIntoApiServer(
  source: string,
  name: string,
  id: string,
): string {
  for (const marker of [
    "// scaffold:api-handler-imports",
    "// scaffold:all-handlers",
  ])
    if (!source.includes(marker))
      throw new Error(`Missing ${marker} in apps/api/src/api/handlers.ts`);
  return source
    .replace(
      "// scaffold:api-handler-imports",
      `import { ${id}Handlers } from "./${name}";\n// scaffold:api-handler-imports`,
    )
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
import { createApiFetchHandler } from "./router";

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
