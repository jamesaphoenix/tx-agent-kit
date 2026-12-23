// @ts-check
import apiSurface from "./rules/api-surface.mjs";
import declaredImports from "./rules/declared-imports.mjs";
import domainLayout from "./rules/domain-layout.mjs";
import domainSchema from "./rules/domain-schema.mjs";
import effectCore from "./rules/effect-core.mjs";
import effectPlatformIo from "./rules/effect-platform-io.mjs";
import effectUi from "./rules/effect-ui.mjs";
import enforceDrizzleListQuery from "./rules/enforce-drizzle-list-query.mjs";
import financialWrites from "./rules/financial-writes.mjs";
import featureBoundaries from "./rules/feature-boundaries.mjs";
import importBoundaries from "./rules/import-boundaries.mjs";
import maxFileLines from "./rules/max-file-lines.mjs";
import noPerRequestRouterBuild from "./rules/no-per-request-router-build.mjs";
import noRawDbOutsideDomains from "./rules/no-raw-db-outside-domains.mjs";
import noRawSql from "./rules/no-raw-sql.mjs";
import noSwallowedErrors from "./rules/no-swallowed-errors.mjs";
import noTypeEscapes from "./rules/no-type-escapes.mjs";
import noUnknown from "./rules/no-unknown.mjs";
import observedCallback from "./rules/observed-callback.mjs";
import operationPolicy from "./rules/operation-policy.mjs";
import schemaDecoders from "./rules/schema-decoders.mjs";
import workspaceEscape from "./rules/workspace-escape.mjs";

export default {
  meta: { name: "agent-kit" },
  rules: {
    "api-surface": apiSurface,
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
    "no-per-request-router-build": noPerRequestRouterBuild,
    "no-raw-db-outside-domains": noRawDbOutsideDomains,
    "no-raw-sql": noRawSql,
    "no-swallowed-errors": noSwallowedErrors,
    "no-type-escapes": noTypeEscapes,
    "no-unknown": noUnknown,
    "observed-callback": observedCallback,
    "operation-policy": operationPolicy,
    "schema-decoders": schemaDecoders,
    "workspace-escape": workspaceEscape,
  },
};
