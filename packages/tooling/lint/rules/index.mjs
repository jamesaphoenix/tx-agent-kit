// @ts-check
import apiSurface from "./api-surface.mjs";
import cognitiveComplexity from "./cognitive-complexity.mjs";
import declaredImports from "./declared-imports.mjs";
import domainLayout from "./domain-layout.mjs";
import domainSchema from "./domain-schema.mjs";
import effectCore from "./effect-core.mjs";
import effectPlatformIo from "./effect-platform-io.mjs";
import effectUi from "./effect-ui.mjs";
import enforceDrizzleListQuery from "./enforce-drizzle-list-query.mjs";
import financialWrites from "./financial-writes.mjs";
import featureBoundaries from "./feature-boundaries.mjs";
import importBoundaries from "./import-boundaries.mjs";
import maxFileLines from "./max-file-lines.mjs";
import maxImports from "./max-imports.mjs";
import maxLinesPerFunction from "./max-lines-per-function.mjs";
import maxMutableBindings from "./max-mutable-bindings.mjs";
import maxStatements from "./max-statements.mjs";
import noModuleMutableState from "./no-module-mutable-state.mjs";
import noPerRequestRouterBuild from "./no-per-request-router-build.mjs";
import noRawDbOutsideDomains from "./no-raw-db-outside-domains.mjs";
import noRawSql from "./no-raw-sql.mjs";
import noSwallowedErrors from "./no-swallowed-errors.mjs";
import noTypeEscapes from "./no-type-escapes.mjs";
import noUnknown from "./no-unknown.mjs";
import noUnvalidatedFetch from "./no-unvalidated-fetch.mjs";
import observedCallback from "./observed-callback.mjs";
import operationPolicy from "./operation-policy.mjs";
import schemaDecoders from "./schema-decoders.mjs";
import tenantQueryScoping from "./tenant-query-scoping.mjs";
import workspaceEscape from "./workspace-escape.mjs";

export const rules = {
  "api-surface": apiSurface,
  "cognitive-complexity": cognitiveComplexity,
  "declared-imports": declaredImports,
  "domain-layout": domainLayout,
  "domain-schema": domainSchema,
  "effect-core": effectCore,
  "effect-platform-io": effectPlatformIo,
  "effect-ui": effectUi,
  "enforce-drizzle-list-query": enforceDrizzleListQuery,
  "financial-writes": financialWrites,
  "feature-boundaries": featureBoundaries,
  "import-boundaries": importBoundaries,
  "max-file-lines": maxFileLines,
  "max-imports": maxImports,
  "max-lines-per-function": maxLinesPerFunction,
  "max-mutable-bindings": maxMutableBindings,
  "max-statements": maxStatements,
  "no-module-mutable-state": noModuleMutableState,
  "no-per-request-router-build": noPerRequestRouterBuild,
  "no-raw-db-outside-domains": noRawDbOutsideDomains,
  "no-raw-sql": noRawSql,
  "no-swallowed-errors": noSwallowedErrors,
  "no-type-escapes": noTypeEscapes,
  "no-unknown": noUnknown,
  "no-unvalidated-fetch": noUnvalidatedFetch,
  "observed-callback": observedCallback,
  "operation-policy": operationPolicy,
  "schema-decoders": schemaDecoders,
  "tenant-query-scoping": tenantQueryScoping,
  "workspace-escape": workspaceEscape,
};
