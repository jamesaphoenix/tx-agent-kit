import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { dirname } from "node:path";
import { causeCode } from "@tx-agent-kit/local-runtime/errors";
import {
  domainApiTest,
  domainExtensions,
  domainPackageJson,
  domainSchemaSource,
  registerDomainTables,
  wireDomainIntoApi,
  wireDomainIntoApiServer,
  type DomainField,
  type DomainScope,
} from "./domain-templates";
import { command } from "./process";
import { Schema } from "effect";

const decodeManifest = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.StructWithRest(
      Schema.Struct({
        dependencies: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String),
        ),
      }),
      [Schema.Record(Schema.String, Schema.Json)],
    ),
  ),
);

const [name, ...args] = process.argv.slice(2);
if (!name || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name))
  throw new Error(
    "Usage: pnpm scaffold:domain <name> --fields title:text [--scope organization|workspace] [--no-generate]",
  );

const argument = (key: string) =>
  args.find((a) => a.startsWith(`--${key}=`))?.slice(key.length + 3) ??
  (args.includes(`--${key}`) ? args[args.indexOf(`--${key}`) + 1] : undefined);

const rawScope = argument("scope") ?? "organization";
if (rawScope !== "organization" && rawScope !== "workspace")
  throw new Error("Invalid scope");
const scope: DomainScope = rawScope;

const raw = argument("fields");
if (!raw) throw new Error("--fields is required");

const fields: DomainField[] = raw.split(",").map((f) => {
  const [key, type, ...rest] = f.split(":");
  if (
    rest.length ||
    !key ||
    !/^[a-z][a-zA-Z0-9]*$/.test(key) ||
    (type !== "text" && type !== "integer" && type !== "boolean") ||
    ["id", "tenantId", "workspaceId", "createdAt"].includes(key)
  )
    throw new Error(`Invalid field ${f}`);
  return { key, type };
});

if (new Set(fields.map((f) => f.key)).size !== fields.length)
  throw new Error("Duplicate fields");

const directory = `packages/domains/${name}`;
try {
  await access(directory);
  throw new Error("Domain already exists");
} catch (e) {
  if (causeCode(e) !== "ENOENT") throw e;
}

const operationsFile = "packages/application/src/operations.ts";
const old = await readFile(operationsFile, "utf8");
for (const marker of ["// scaffold:imports", "// scaffold:operations"])
  if (!old.includes(marker))
    throw new Error(`Missing ${marker}; nothing changed.`);

const id = name.replaceAll("-", "_");
const typeName = name
  .split("-")
  .map((w) => w[0].toUpperCase() + w.slice(1))
  .join("");

// Check every registration surface before creating files.
registerDomainTables(
  await readFile("packages/db/src/tenant.ts", "utf8"),
  id,
  name,
);
const resourceSource = await readFile(
  "packages/application/src/resources.ts",
  "utf8",
);
if (
  !resourceSource.includes("// scaffold:resource-imports") ||
  !resourceSource.includes("// scaffold:resources")
)
  throw new Error("Missing resource registry markers; nothing changed");
const apiFile = "packages/application/src/api.ts";
const apiSource = await readFile(apiFile, "utf8");
wireDomainIntoApi(apiSource, name, id, typeName, scope);
const apiServerFile = "apps/api/src/index.ts";
const apiServerSource = await readFile(apiServerFile, "utf8");
wireDomainIntoApiServer(apiServerSource, name, id, typeName);

const put = async (path: string, content: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content.trim() + "\n");
};

const generated = domainExtensions(name, id, typeName, scope, fields);

await put(`${directory}/package.json`, domainPackageJson(name));
await put(`${directory}/src/schema.ts`, domainSchemaSource(id, scope, fields));
await put(`${directory}/src/api.ts`, generated.api);
await put(`${directory}/src/service.ts`, generated.service);
await put(
  `${directory}/src/index.ts`,
  `export * from "./api";
export * from "./schema";
export * from "./service";`,
);
await put(`${directory}/src/testing.ts`, generated.factory);

const scopeFields = scope === "workspace" ? ", workspaceId: Schema.String" : "";
const route = `/api/organizations/:tenantId/${scope === "workspace" ? "workspaces/:workspaceId/" : ""}${name}`;
const createPayload = `{ ${fields.map((f) => `${f.key}: i.${f.key}`).join(", ")} }`;
const changedField = (key: string) =>
  `i.${key} !== undefined ? { ${key}: i.${key} } : {}`;
// A lone field needs no wrapping object; lint rejects the redundant spread.
const updatePayload =
  fields.length === 1
    ? changedField(fields[0].key)
    : `{ ${fields.map((f) => `...(${changedField(f.key)})`).join(", ")} }`;

await put(
  `packages/application/src/operations/${name}.ts`,
  `import { Schema } from "effect";
import {
  ${typeName}ListQuery,
  ${typeName}PageSchema,
  ${typeName}Row,
  ${typeName}Service,
  Create${typeName},
  Update${typeName},
} from "@tx-agent-kit/${name}";
import { inTenant } from "../context";
import { op } from "../operation";

const Scope = Schema.Struct({ tenantId: Schema.String${scopeFields} });
const Resource = Schema.Struct({
  tenantId: Schema.String,
  id: Schema.String${scopeFields},
});

export const ${id}Operations = {
  ${id}_list: op(
    "${id}_list",
    "${name} list",
    "GET",
    "${route}",
    Schema.Struct({
      ...Scope.fields,
      ...${typeName}ListQuery.InputSchema.fields,
    }),
    ${typeName}PageSchema,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        ${typeName}Service.use((s) => s.list(${scope === "workspace" ? "i.workspaceId, " : ""}i)),
        ${typeName}Service.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: false,
      kind: "crud",
      resource: "${name}",
      action: "list",
      group: "${id}",
    },
  ),
  ${id}_get: op(
    "${id}_get",
    "${name} get",
    "GET",
    "${route}/:id",
    Resource,
    ${typeName}Row,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        ${typeName}Service.use((s) => s.get(${scope === "workspace" ? "i.workspaceId, " : ""}i.id)),
        ${typeName}Service.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: false,
      kind: "crud",
      resource: "${name}",
      action: "get",
      group: "${id}",
    },
  ),
  ${id}_create: op(
    "${id}_create",
    "${name} create",
    "POST",
    "${route}",
    Schema.Struct({ ...Scope.fields, ...Create${typeName}.fields }),
    ${typeName}Row,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        ${typeName}Service.use((s) => s.create(${scope === "workspace" ? "i.workspaceId, " : ""}${createPayload})),
        ${typeName}Service.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      kind: "crud",
      resource: "${name}",
      action: "create",
      group: "${id}",
    },
  ),
  ${id}_update: op(
    "${id}_update",
    "${name} update",
    "PATCH",
    "${route}/:id",
    Schema.Struct({ ...Resource.fields, ...Update${typeName}.fields }),
    ${typeName}Row,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        ${typeName}Service.use((s) => s.update(${scope === "workspace" ? "i.workspaceId, " : ""}i.id, ${updatePayload})),
        ${typeName}Service.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      kind: "crud",
      resource: "${name}",
      action: "update",
      group: "${id}",
    },
  ),
  ${id}_remove: op(
    "${id}_remove",
    "${name} remove",
    "DELETE",
    "${route}/:id",
    Resource,
    ${typeName}Row,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        ${typeName}Service.use((s) => s.remove(${scope === "workspace" ? "i.workspaceId, " : ""}i.id)),
        ${typeName}Service.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      admin: true,
      kind: "crud",
      resource: "${name}",
      action: "remove",
      group: "${id}",
    },
  ),
};
${generated.resource}`,
);

const resourceRegistry = "packages/application/src/resources.ts";
await writeFile(
  resourceRegistry,
  (await readFile(resourceRegistry, "utf8"))
    .replace(
      "// scaffold:resource-imports",
      `import { ${id}Resource } from "./operations/${name}";\n// scaffold:resource-imports`,
    )
    .replace(
      "// scaffold:resources",
      `${id}Resource,\n  // scaffold:resources`,
    ),
);

const fixture = fields
  .map(
    (f) =>
      `${f.key}: ${f.type === "text" ? "'example'" : f.type === "boolean" ? "true" : "1"}`,
  )
  .join(", ");

await put(
  `packages/application/src/operations/${name}.integration.test.ts`,
  `import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { run } from "@tx-agent-kit/runtime";
import { createApplication } from "../application";

it("${name}: authenticated CRUD validates scope and empty updates", async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: crypto.randomUUID() + "@example.test",
      name: "Builder",
      password: "scaffold-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: "Bearer " + login.token }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Scaffold test", slug: crypto.randomUUID() },
      actor,
    ),
  );
  ${scope === "workspace" ? 'const teams = await run(app.execute("listWorkspaces", { tenantId: org.id }, actor));' : ""}
  const context = {
    tenantId: org.id${scope === "workspace" ? ",\n    workspaceId: teams[0].id" : ""},
  };
  const row = await run(
    app.execute("${id}_create", { ...context, ${fixture} }, actor),
  );
  expect(
    (await run(app.execute("${id}_list", context, actor))).items.map(
      (r) => r.id,
    ),
  ).toContain(row.id);
  await expect(
    run(app.execute("${id}_list", { ...context, tenantId: "foreign" }, actor)),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    run(app.execute("${id}_update", { ...context, id: row.id }, actor)),
  ).rejects.toMatchObject({ code: "invalid" });
  ${scope === "workspace" ? `await expect(run(app.execute("${id}_list", { ...context, workspaceId: "foreign" }, actor))).rejects.toMatchObject({ code: "not_found" });` : ""}
  await run(
    app.execute("${id}_update", { ...context, id: row.id, ${fixture} }, actor),
  );
  await run(app.execute("${id}_remove", { ...context, id: row.id }, actor));
  expect((await run(app.execute("${id}_list", context, actor))).items).toEqual(
    [],
  );
});`,
);

await put(
  `apps/api/src/${name}.integration.test.ts`,
  domainApiTest(name, typeName, scope, fields),
);

await writeFile(
  operationsFile,
  old
    .replace(
      "// scaffold:imports",
      `import { ${id}Operations } from "./operations/${name}";\n// scaffold:imports`,
    )
    .replace(
      "// scaffold:operations",
      `...${id}Operations,\n  // scaffold:operations`,
    ),
);

await writeFile(
  apiFile,
  wireDomainIntoApi(await readFile(apiFile, "utf8"), name, id, typeName, scope),
);
await writeFile(
  apiServerFile,
  wireDomainIntoApiServer(
    await readFile(apiServerFile, "utf8"),
    name,
    id,
    typeName,
  ),
);

const registry = "packages/db/src/tenant.ts";
const source = await readFile(registry, "utf8");
await writeFile(
  registry,
  `import { tenantTables as ${id} } from "@tx-agent-kit/${name}/schema";\n` +
    registerDomainTables(source, id, name),
);

const config = "drizzle.tenant.config.ts";
await writeFile(
  config,
  (await readFile(config, "utf8")).replace("domains/{", `domains/{${name},`),
);

for (const file of [
  "packages/application/package.json",
  "packages/db/package.json",
]) {
  const { dependencies = {}, ...manifest } = decodeManifest(
    await readFile(file, "utf8"),
  );
  const next = {
    ...manifest,
    dependencies: { ...dependencies, [`@tx-agent-kit/${name}`]: "workspace:*" },
  };
  await writeFile(file, JSON.stringify(next, null, 2) + "\n");
}

console.log(
  `Generated ${name}: domain contracts and Effect services, application registrations, scoped operation catalog, ownership registration and co-located integration test.`,
);

if (!args.includes("--no-generate")) {
  await command("pnpm", ["install"]);
  await command("pnpm", ["db:generate"]);
  await command("pnpm", [
    "exec",
    "tsx",
    "scripts/generate-agent-instructions.ts",
  ]);
}
