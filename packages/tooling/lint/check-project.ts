import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { controlOwnership, tenantOwnership } from "@tx-agent-kit/db";
import { getTableConfig } from "@tx-agent-kit/runtime/schema";
import { getTableName, type Table } from "drizzle-orm";
import { Schema } from "effect";
import * as application from "@tx-agent-kit/application";
import { repositoryRoot } from "./context.mjs";
import { checkCrudContracts } from "./crud-contracts";
import {
  checkFactoryCoverage,
  createFsModuleResolver,
  factoryNames,
} from "./factories";
import { scanInternalTableLeaks } from "./internal-tables";
import { checkOperationPolicies } from "./operation-policy";
import {
  checkApplicationEntry,
  checkDependencyCycles,
  checkDomainNames,
  checkFeatureFolders,
  checkOwnership,
  schemaTables,
} from "./project";
import { scanNoEmDash } from "./no-em-dash";
import { scanHardcodedSecrets } from "./secrets";
import { scanStructuralHealth } from "./structural";
import { scanSuppressions } from "./suppressions";
import { checkTenantColumns, checkTenantIndexes } from "./tenant-columns";
import { scanUnusedDependencies } from "./unused-deps";

const root = repositoryRoot(process.cwd());
const domains = (
  await readdir(join(root, "packages/domains"), { withFileTypes: true })
)
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const schemas = await Promise.all(
  domains.map(async (owner) => {
    const files = ["schema.ts", "schema.internal.ts"] as const;
    const discovered = [];
    for (const file of files) {
      const path = `packages/domains/${owner}/src/${file}`;
      const abs = join(root, path);
      if (!existsSync(abs)) continue;
      discovered.push(...schemaTables(path, await readFile(abs, "utf8")));
    }
    return discovered;
  }),
);

const registrations = [
  ...Object.entries(controlOwnership).flatMap(([owner, tables]) =>
    Object.values<Table>(tables).map((table) => ({
      owner,
      name: getTableName(table),
    })),
  ),
  ...Object.entries(tenantOwnership).flatMap(([owner, tables]) =>
    Object.values<Table>(tables).map((table) => ({
      owner,
      name: getTableName(table),
    })),
  ),
];

const topPackages = (
  await readdir(join(root, "packages"), { withFileTypes: true })
)
  .filter(
    (entry) =>
      entry.isDirectory() &&
      entry.name !== "domains" &&
      entry.name !== "tooling" &&
      existsSync(join(root, "packages", entry.name, "package.json")),
  )
  .map((entry) => `packages/${entry.name}`);

const manifestDirs = [
  ...topPackages,
  ...domains.map((name) => `packages/domains/${name}`),
];

const decodeManifest = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      exports: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
);

const manifests = await Promise.all(
  manifestDirs.map(async (directory) => ({
    directory,
    manifest: decodeManifest(
      await readFile(join(root, directory, "package.json"), "utf8"),
    ),
  })),
);

const factories = await Promise.all(
  domains.map(async (owner) => {
    const testingAbs = join(root, `packages/domains/${owner}/src/testing.ts`);
    if (!existsSync(testingAbs)) return { owner, names: [] };
    return {
      owner,
      names: factoryNames(
        await readFile(testingAbs, "utf8"),
        createFsModuleResolver(testingAbs),
      ),
    };
  }),
);

const featuresDirectory = join(root, "packages/application/src/features");
const featureFiles = await Promise.all(
  (await readdir(featuresDirectory, { recursive: true }))
    // A test may use any domain's factories without serving its operations.
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    .map(async (path) => ({
      path,
      content: await readFile(join(featuresDirectory, path), "utf8"),
    })),
);

const [
  secretFailures,
  internalLeakFailures,
  suppressionFailures,
  structuralFailures,
  unusedDepFailures,
  emDashFailures,
] = await Promise.all([
  scanHardcodedSecrets(root),
  scanInternalTableLeaks(root),
  scanSuppressions(root),
  scanStructuralHealth(root),
  scanUnusedDependencies(root),
  scanNoEmDash(root),
]);

const failures = [
  ...checkOperationPolicies(application.operations),
  ...checkDomainNames(
    manifests.map(({ directory, manifest }) => ({
      directory,
      name: manifest.name,
    })),
  ),
  ...checkFeatureFolders(featureFiles),
  ...checkApplicationEntry(application),
  ...manifests
    .filter(
      ({ directory, manifest }) =>
        directory.startsWith("packages/domains/") &&
        manifest.exports?.["./testing"] !== "./src/testing.ts",
    )
    .map(({ manifest }) => `Missing public testing export: ${manifest.name}`),
  ...checkCrudContracts(application.operations, application.resources),
  ...checkFactoryCoverage(registrations, factories),
  ...checkOwnership(schemas.flat(), registrations),
  ...checkTenantColumns(tenantOwnership),
  ...checkTenantIndexes(
    [
      ...Object.values(controlOwnership),
      ...Object.values(tenantOwnership),
    ].flatMap((tables) => Object.values(tables).map((table) => getTableConfig(table))),
  ),
  ...checkDependencyCycles(
    Object.fromEntries(
      manifests.map(({ manifest }) => [
        manifest.name,
        Object.keys(manifest.dependencies ?? {}),
      ]),
    ),
  ),
  ...secretFailures,
  ...internalLeakFailures,
  ...suppressionFailures,
  ...structuralFailures,
  ...unusedDepFailures,
  ...emDashFailures,
];

if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Project invariants OK: ${schemas.length} domain schemas; ${registrations.length} tables with one owner; acyclic package and module dependencies; no folder sprawl, unused runtime deps, em dashes, hardcoded secrets, internal table leaks or lint suppressions.`,
  );
}
