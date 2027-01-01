import ts from "typescript";

export interface DomainField {
  key: string;
  type: "text" | "integer" | "boolean";
}

export type DomainScope = "organization" | "workspace";

export interface DomainTemplateSpec {
  readonly name: string;
  readonly id: string;
  readonly typeName: string;
  readonly scope: DomainScope;
  readonly fields: readonly DomainField[];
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
    "tenantTable",
    "text",
  ];
  return `import { ${helpers.join(", ")} } from "@tx-agent-kit/runtime/schema";

export const ${id} = tenantTable(
  ${JSON.stringify(id)},
  {
${columns.join("\n")}
  },
  (t) => [index(${JSON.stringify(`${id}_tenant`)}).on(t.tenantId, t.createdAt)],
);

export const tenantTables = { ${id} };`;
}

export function domainApiSource(spec: DomainTemplateSpec): string {
  const { id, typeName, scope, fields } = spec;
  const publicColumns = [
    "id",
    "tenantId",
    ...(scope === "workspace" ? ["workspaceId"] : []),
    "createdAt",
    ...fields.map((field) => field.key),
  ]
    .map((column) => `    ${JSON.stringify(column)},`)
    .join("\n");
  const createFields = fields
    .map((field) => `  ${field.key}: ${typeName}Schema.fields.${field.key},`)
    .join("\n");
  const updateFields = fields
    .map(
      (field) =>
        `  ${field.key}: Schema.optional(Create${typeName}.fields.${field.key}),`,
    )
    .join("\n");
  const filterDefs = fields
    .map((field) => `    ${field.key}: Filter.${field.type},`)
    .join("\n");

  return `import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { ${id} } from "./schema";

export const ${typeName}Schema = publicRecord(createSelectSchema(${id}), {
  public: [
${publicColumns}
  ],
  private: [],
});

export const Create${typeName} = Schema.Struct({
${createFields}
});

export const Update${typeName} = Schema.Struct({
${updateFields}
}).pipe(Schema.check(Schema.isMinProperties(1)));

export const ${typeName}ListQuery = defineListQuery({
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
${filterDefs}
  },
});`;
}

function domainServiceMethods(
  id: string,
  typeName: string,
  scope: DomainScope,
): string {
  const workspace = scope === "workspace";
  const scopeArg = workspace ? "workspaceId: string, " : "";
  const scopeValues = workspace ? "\n              workspaceId," : "";
  const whereClause = workspace ? `, eq(${id}.workspaceId, workspaceId)` : "";
  const notFound = JSON.stringify(`${typeName} not found.`);
  const notCreated = JSON.stringify(`${typeName} was not created.`);

  return `        list: (
          ${scopeArg}input: ListQueryInput<typeof ${typeName}ListQuery> = {},
        ) =>
          runListQuery(db, ${typeName}ListQuery, input, {
            table: ${id},
            where: and(eq(${id}.tenantId, tenantId)${whereClause}),
          }),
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
            Effect.flatMap((rows) => required(rows[0], ${notFound})),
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
            Effect.flatMap((rows) => required(rows[0], ${notCreated})),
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
            return yield* required(row, ${notFound});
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
            Effect.flatMap((rows) => required(rows[0], ${notFound})),
          ),`;
}

export function domainServiceSource(
  name: string,
  id: string,
  typeName: string,
  scope: DomainScope,
): string {
  return `import { Context, Effect, Layer, Schema } from "effect";
import { and, eq } from "drizzle-orm";
import {
  Database,
  attempt,
  failure,
  required,
  runListQuery,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { ${id} } from "./schema";
import {
  ${typeName}ListQuery,
  Update${typeName},
  type Create${typeName},
} from "./api";

export class ${typeName}Service extends Context.Service<${typeName}Service>()(
  ${JSON.stringify(`@domains/${name}/service/${typeName}Service`)},
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      return {
${domainServiceMethods(id, typeName, scope)}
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

export function domainExtensions(spec: DomainTemplateSpec) {
  const api = domainApiSource(spec);
  const service = domainServiceSource(
    spec.name,
    spec.id,
    spec.typeName,
    spec.scope,
  );
  const factory = domainTestingSource(spec.id, spec.typeName, spec.scope);
  return { api, service, factory };
}

function registrationEditForDeclaration(
  file: ts.SourceFile,
  declaration: ts.VariableDeclaration,
  id: string,
  name: string,
): { readonly offset: number; readonly text: string } | undefined {
  if (
    !ts.isIdentifier(declaration.name) ||
    !declaration.initializer ||
    !ts.isObjectLiteralExpression(declaration.initializer)
  ) {
    return undefined;
  }
  const key = declaration.name.text;
  if (key !== "tenantSchema" && key !== "tenantOwnership") return undefined;
  const entry =
    key === "tenantSchema" ? `...${id}` : `${JSON.stringify(name)}:${id}`;
  return {
    offset: declaration.initializer.getStart(file) + 1,
    text: `\n  ${entry},`,
  };
}

function collectTableRegistrationEdits(
  file: ts.SourceFile,
  id: string,
  name: string,
): Array<{ readonly offset: number; readonly text: string }> {
  const edits: Array<{ readonly offset: number; readonly text: string }> = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const edit = registrationEditForDeclaration(file, declaration, id, name);
      if (edit) edits.push(edit);
    }
  }
  return edits;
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
  const edits = collectTableRegistrationEdits(file, id, name);
  if (edits.length !== 2) {
    throw new Error(
      "Expected tenantSchema and tenantOwnership object registrations",
    );
  }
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

function formatContractDefinition(options: {
  readonly id: string;
  readonly name: string;
  readonly action: string;
  readonly path: string;
  readonly access: string;
  readonly effects: string;
  readonly rest: readonly string[];
}): string {
  return [
    `id: "${options.id}_${options.action}"`,
    `group: "${options.id}"`,
    `command: "${options.name} ${options.action}"`,
    `path: "${options.path}"`,
    `access: "${options.access}"`,
    `effects: ${options.effects}`,
    ...options.rest,
  ]
    .map((line) => `  ${line},`)
    .join("\n");
}

/** The feature's contract: every endpoint, catalogue entry and MCP tool derives from it. */
export function domainContractSource(spec: DomainTemplateSpec): string {
  const { name, id, typeName, scope, fields } = spec;
  const route = domainRoute(name, scope);
  const workspace = scope === "workspace";
  const collection = workspace ? "workspaceParams" : "tenantParams";
  const item = workspace ? "{ ...workspaceParams, id: ApiId }" : "resourceParams";
  const platform = [
    ...(workspace ? ["ApiId"] : []),
    "bodyContract",
    "contract",
    "DELETE",
    "listContract",
    "READ",
    ...(workspace ? [] : ["resourceParams"]),
    "signedInGroup",
    ...(workspace ? ["workspaceParams"] : ["tenantParams"]),
    "WRITE",
  ];
  const def = (
    action: string,
    path: string,
    access: string,
    extra: { readonly effects: string; readonly rest: readonly string[] },
  ) =>
    formatContractDefinition({
      id,
      name,
      action,
      path,
      access,
      effects: extra.effects,
      rest: extra.rest,
    });

  return `import {
  Create${typeName},
  ${typeName}ListQuery,
  ${typeName}Schema,
  Update${typeName},
} from "@domains/${name}/api";
import {
${platform.map((line) => `  ${line},`).join("\n")}
} from "../../platform/contract";

export const list = listContract({
${def("list", route, "member", { effects: "READ", rest: [`params: ${collection}`, `query: ${typeName}ListQuery`, `item: ${typeName}Schema`] })}
});

export const get = contract("GET", {
${def("get", `${route}/:id`, "member", { effects: "READ", rest: [`params: ${item}`, `output: ${typeName}Schema`] })}
});

export const create = bodyContract("POST", {
${def("create", route, "admin", { effects: "WRITE", rest: [`params: ${collection}`, `body: Create${typeName}`, `output: ${typeName}Schema`] })}
});

export const update = bodyContract("PATCH", {
${def("update", `${route}/:id`, "admin", { effects: "WRITE", rest: [`params: ${item}`, `body: Update${typeName}`, `output: ${typeName}Schema`] })}
});

export const remove = contract("DELETE", {
${def("remove", `${route}/:id`, "admin", { effects: "DELETE", rest: [`params: ${item}`, `output: ${typeName}Schema`] })}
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

export function domainOperationsSource(spec: DomainTemplateSpec): string {
  const { name, id, typeName, scope, fields } = spec;
  const scoped = (...args: readonly string[]) =>
    [...(scope === "workspace" ? ["i.workspaceId"] : []), ...args].join(", ");
  const createPayload = `{ ${fields.map((f) => `${f.key}: i.${f.key}`).join(", ")} }`;
  const changedField = (key: string) =>
    `i.${key} !== undefined ? { ${key}: i.${key} } : {}`;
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
    throw new Error(
      `The API already has a group called ${id}; choose another domain name`,
    );
  return source
    .replace(
      "// scaffold:api-imports",
      `import { ${id}Contracts, ${id}Group } from "./features/${name}/contract";\n// scaffold:api-imports`,
    )
    .replace(
      "// scaffold:api-exports",
      `export { ${typeName}ListQuery, ${typeName}Schema } from "@domains/${name}/api";\n// scaffold:api-exports`,
    )
    .replace("// scaffold:api-groups", `${id}Group,\n    // scaffold:api-groups`)
    .replace(
      "// scaffold:api-contracts",
      `...${id}Contracts,\n  // scaffold:api-contracts`,
    );
}

/** The API file that connects a new domain's endpoints to its operations. */
export function domainApiHandlers(id: string): string {
  return `import { operationsById } from "@tx-agent-kit/application";
import { AppApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed } from "./run-operation";

export const ${id}Handlers = HttpApiBuilder.group(AppApi, "${id}", (handlers) =>
  handlers
    .handle("${id}_list", (req) =>
      runAuthed(operationsById.${id}_list, { ...req.params, ...req.query }),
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
  id: string,
  scope: DomainScope,
  fields: readonly DomainField[],
) {
  const example = { text: "example", integer: 1, boolean: true };
  const other = { text: "other", integer: 2, boolean: false };
  const each = <Value>(value: (type: DomainField["type"]) => Value) =>
    JSON.stringify(
      Object.fromEntries(fields.map(({ key, type }) => [key, value(type)])),
    );
  const workspace = scope === "workspace" ? ", workspaceId" : "";

  return `import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { assert, expect, it } from "vitest";
import { signIn } from "./testing";

it(${JSON.stringify(`${name}: the typed client creates rows and reads them by filter, page by page`)}, async () => {
  await run(
    Effect.gen(function* () {
      const { client, tenantId${workspace} } = yield* signIn(env);
      const params = { tenantId${workspace} };
      const ids: string[] = [];
      for (let index = 0; index < 3; index++) {
        const row = yield* client.${id}.${id}_create({
          params,
          payload: ${each((type) => example[type])},
        });
        ids.push(row.id);
      }
      ids.sort();

      const query = {
        limit: 2,
        sortBy: "id",
        sortOrder: "asc",
        filters: ${each((type) => ({ eq: example[type] }))},
      } as const;
      const first = yield* client.${id}.${id}_list({ params, query });
      assert(first.nextCursor !== null, "a full page with more behind it has a next cursor");
      const second = yield* client.${id}.${id}_list({
        params,
        query: { ...query, cursor: first.nextCursor },
      });
      expect([...first.items, ...second.items].map((row) => row.id)).toEqual(ids);
      expect(second.nextCursor).toBeNull();

      const others = yield* client.${id}.${id}_list({
        params,
        query: { filters: ${each((type) => ({ eq: other[type] }))} },
      });
      expect(others.items).toEqual([]);

      const one = yield* client.${id}.${id}_get({ params: { ...params, id: ids[0] } });
      expect(one).toEqual(first.items[0]);
    }),
  );
});`;
}
