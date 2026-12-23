import {
  makePageSchema,
  type ListFilters,
  type ListQueryDefinition,
} from "@tx-agent-kit/query";
import { AppHttpErrors, ValidationError } from "@tx-agent-kit/runtime/errors";
import { Array, Context, Schema } from "effect";
import type { HttpRouter } from "effect/http";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import type { Access, Effects, Exposure } from "./policy";

export const ApiId = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(200)),
);

export const ApiName = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(200)),
);

export const ApiEmail = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
);

export const ApiOkSchema = Schema.Struct({ ok: Schema.Boolean });

/** An unknown field fails every request. A misspelt filter that is ignored would find every row. */
export const refuseUnknownFields = { onExcessProperty: "error" } as const;

/** Refuses every field, which a struct without fields does not do, whatever its options say. */
export const NoFields = Schema.Struct({}).check(
  Schema.isPropertyNames(Schema.Never.annotate({ message: "Expected no excess property" })),
);

/** Path parameters shared by most operations. */
export const idParams = { id: ApiId };
export const tenantParams = { tenantId: ApiId };
export const workspaceParams = { tenantId: ApiId, workspaceId: ApiId };
export const resourceParams = { tenantId: ApiId, id: ApiId };

export interface ApiPrincipal {
  readonly userId: string;
  readonly headers: Headers;
  readonly keyTenantId?: string;
  readonly permissions?: string[];
  readonly credential?: "key" | "oauth";
}

export class Principal extends Context.Service<Principal, ApiPrincipal>()(
  "@tx-agent-kit/application/platform/contract/Principal",
) {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: Principal }
>()("Authentication", { error: AppHttpErrors }) {}

/** Tells the caller which part of a malformed request is wrong, instead of an empty 400. */
export class RequestValidation extends HttpApiMiddleware.Service<RequestValidation>()(
  "RequestValidation",
  { error: ValidationError },
) {}

export const READ: Effects = {
  readOnly: true,
  billable: false,
  destructive: false,
  idempotent: true,
};
export const WRITE: Effects = {
  readOnly: false,
  billable: false,
  destructive: false,
  idempotent: false,
};
export const WRITE_IDEMPOTENT: Effects = { ...WRITE, idempotent: true };
/** Removes something for good; running it twice changes nothing more. */
export const DELETE: Effects = { ...WRITE_IDEMPOTENT, destructive: true };
/** Spends the customer's money or credits, or opens the page where they pay. */
export const BILLABLE: Effects = { ...WRITE, billable: true };
/** Spends the customer's money or credits; safe to retry with the same id. */
export const BILLABLE_IDEMPOTENT: Effects = {
  ...WRITE_IDEMPOTENT,
  billable: true,
};

interface RootDefinition<Id, Group, Path, Output> extends Pick<Exposure, "protocol" | "surfaces"> {
  readonly id: Id;
  readonly group: Group;
  readonly command: string;
  readonly path: Path;
  readonly access: Access;
  readonly effects: Effects;
  readonly output: Output;
  readonly module?: string;
}

interface Definition<Id, Group, Path, Params, Output> extends RootDefinition<
  Id,
  Group,
  Path,
  Output
> {
  readonly params: Params;
}

interface RootListDefinition<Id, Group, Path, SortKey extends string, Filters extends ListFilters, Item>
  extends Omit<RootDefinition<Id, Group, Path, Item>, "output"> {
  /** The domain's list query, which says what a caller may sort and filter by. */
  readonly query: ListQueryDefinition<SortKey, Filters>;
  readonly item: Item;
}

/** An operation whose input is entirely in the path. */
export const contract = <
  const Id extends string,
  const Group extends string,
  const Method extends "GET" | "POST" | "PATCH" | "DELETE",
  const Path extends HttpRouter.PathInput,
  Params extends Schema.Struct.Fields,
  Output extends Schema.Top,
>(
  method: Method,
  definition: Definition<Id, Group, Path, Params, Output>,
) => ({
  ...definition,
  method,
  input: Schema.Struct(definition.params),
  endpoint: HttpApiEndpoint.make(method)(definition.id, definition.path, {
    params: definition.params,
    success: definition.output,
    error: AppHttpErrors,
  }),
});


/** A GET that returns one page. Its paging, sorting and filters come from the domain's list query. */
export const listContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  Params extends Schema.Struct.Fields,
  SortKey extends string,
  Filters extends ListFilters,
  Item extends Schema.Top,
>(
  definition: RootListDefinition<Id, Group, Path, SortKey, Filters, Item> & {
    readonly params: Params;
  },
) => {
  const output = makePageSchema(definition.item);
  return {
    ...definition,
    method: "GET" as const,
    input: Schema.Struct({ ...definition.params, ...definition.query.InputSchema.fields }),
    output,
    endpoint: HttpApiEndpoint.get(definition.id, definition.path, {
      params: definition.params,
      query: definition.query.QuerySchema,
      success: output,
      error: AppHttpErrors,
    }),
  };
};

/** An operation with a JSON body. Its input is the path parameters and the body together. */
export const bodyContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  Params extends Schema.Struct.Fields,
  Body extends Schema.Struct.Fields,
  Output extends Schema.Top,
>(
  method: "POST" | "PATCH",
  definition: Definition<Id, Group, Path, Params, Output> & {
    readonly body: Schema.Struct<Body>;
  },
) => ({
  ...definition,
  method,
  input: Schema.Struct({ ...definition.params, ...definition.body.fields }),
  endpoint: HttpApiEndpoint.make(method)(definition.id, definition.path, {
    params: definition.params,
    payload: definition.body,
    success: definition.output,
    error: AppHttpErrors,
  }),
});

/*
 * The root helpers are for paths without parameters, such as /api/organizations. The endpoint then
 * declares none either, so the typed client does not ask callers for an empty `params`.
 */

/** An operation that takes no input. */
export const rootContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  Output extends Schema.Top,
>(
  method: "GET",
  definition: RootDefinition<Id, Group, Path, Output>,
) => ({
  ...definition,
  method,
  params: {},
  input: NoFields,
  endpoint: HttpApiEndpoint.make(method)(definition.id, definition.path, {
    success: definition.output,
    error: AppHttpErrors,
  }),
});

/** A `listContract` for a path without parameters. */
export const rootListContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  SortKey extends string,
  Filters extends ListFilters,
  Item extends Schema.Top,
>(
  definition: RootListDefinition<Id, Group, Path, SortKey, Filters, Item>,
) => {
  const output = makePageSchema(definition.item);
  return {
    ...definition,
    method: "GET" as const,
    params: {},
    input: definition.query.InputSchema,
    output,
    endpoint: HttpApiEndpoint.get(definition.id, definition.path, {
      query: definition.query.QuerySchema,
      success: output,
      error: AppHttpErrors,
    }),
  };
};

/** A GET whose input is its own query string. */
export const rootQueryContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  Query extends Schema.Struct.Fields,
  Output extends Schema.Top,
>(
  definition: RootDefinition<Id, Group, Path, Output> & {
    readonly query: Schema.Struct<Query>;
  },
) => ({
  ...definition,
  method: "GET" as const,
  params: {},
  input: definition.query,
  endpoint: HttpApiEndpoint.get(definition.id, definition.path, {
    query: definition.query,
    success: definition.output,
    error: AppHttpErrors,
  }),
});

/** An operation whose input is its JSON body. */
export const rootBodyContract = <
  const Id extends string,
  const Group extends string,
  const Path extends HttpRouter.PathInput,
  Body extends Schema.Struct.Fields,
  Output extends Schema.Top,
>(
  method: "POST" | "PATCH",
  definition: RootDefinition<Id, Group, Path, Output> & {
    readonly body: Schema.Struct<Body>;
  },
) => ({
  ...definition,
  method,
  params: {},
  input: definition.body,
  endpoint: HttpApiEndpoint.make(method)(definition.id, definition.path, {
    payload: definition.body,
    success: definition.output,
    error: AppHttpErrors,
  }),
});

/** What every contract says about its operation, whatever its input and output are. */
export interface OperationContract extends Exposure {
  readonly id: string;
  readonly group: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly access: Access;
  readonly effects: Effects;
  readonly module?: string;
}

interface EndpointContract<Group> {
  readonly group: Group;
  readonly endpoint: HttpApiEndpoint.Constraint;
}

/** The HTTP API group for contracts anyone may call. */
export const publicGroup = <
  const Group extends string,
  const Contracts extends Array.NonEmptyReadonlyArray<EndpointContract<Group>>,
>(
  group: Group,
  contracts: Contracts,
) =>
  HttpApiGroup.make(group)
    .add(...Array.map(contracts, (item): Contracts[number]["endpoint"] => item.endpoint))
    .middleware(RequestValidation);

/** The HTTP API group for contracts that need a signed-in caller, who is asked to sign in first. */
export const signedInGroup = <
  const Group extends string,
  const Contracts extends Array.NonEmptyReadonlyArray<EndpointContract<Group>>,
>(
  group: Group,
  contracts: Contracts,
) => publicGroup(group, contracts).middleware(Authentication);
