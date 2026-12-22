import { Credits } from "@tx-agent-kit/credits";
import { FeatureBoard } from "@tx-agent-kit/feature-board";
import { Organizations } from "@tx-agent-kit/organization";
import { InvitationSchema, TeamSchema } from "@tx-agent-kit/organization/api";
import {
  failure,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import {
  ApiId,
  ApiName,
  ApiOkSchema,
  ApiRoleSchema,
  MemberWithProfileSchema,
} from "../api";
import { systemAdministrator } from "../authorization";
import {
  inControl,
  inTenant,
  placeTenant,
  type ApplicationContext,
  type SignedInContext,
} from "../context";

export const ID = ApiId;
export const Name = ApiName;
export const Empty = Schema.Struct({});
export const Tenant = Schema.Struct({ tenantId: ID });
export const Resource = Schema.Struct({ tenantId: ID, id: ID });
export const ListParams = Schema.Struct({
  limit: Schema.optional(
    Schema.Finite.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
  ),
  cursor: Schema.optional(Schema.String),
  offset: Schema.optional(
    Schema.Finite.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isBetween({ minimum: 0, maximum: 10000 })),
    ),
  ),
  sortBy: Schema.optional(Schema.String),
  sortOrder: Schema.optional(Schema.Literals(["asc", "desc"])),
});
export const TenantList = Tenant.pipe(Schema.fieldsAssign(ListParams.fields));
export const ResourceList = Resource.pipe(Schema.fieldsAssign(ListParams.fields));

/** Map list parameters onto a domain list query, rejecting a sort field the query does not allow. */
export function toListQueryInput<SortKey extends string>(
  input: {
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
    readonly offset?: number | undefined;
    readonly sortBy?: string | undefined;
    readonly sortOrder?: "asc" | "desc" | undefined;
  },
  def: { readonly sortable: ReadonlyArray<SortKey> },
  defaultLimit = 100,
): Effect.Effect<
  {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly offset?: number | undefined;
    readonly sortBy?: SortKey | undefined;
    readonly sortOrder?: "asc" | "desc" | undefined;
  },
  DomainError
> {
  const requested = input.sortBy;
  const sortBy =
    requested === undefined
      ? undefined
      : def.sortable.find((key) => key === requested);
  if (requested !== undefined && sortBy === undefined)
    return Effect.fail(
      failure("invalid", `Field "${requested}" is not sortable`),
    );
  return Effect.succeed({
    limit: input.limit ?? defaultLimit,
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {}),
    ...(sortBy !== undefined ? { sortBy } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  });
}

export const Ok = ApiOkSchema;
export const Role = ApiRoleSchema;
export const Workspace = TeamSchema;
export const Member = MemberWithProfileSchema;
export const Invite = InvitationSchema;

/** Run a handler that needs the caller, failing as unauthorized when nobody is signed in. */
export const signedIn =
  <I, A>(
    handler: (c: SignedInContext, input: I) => Effect.Effect<A, DomainError>,
  ) =>
  (c: ApplicationContext, input: I): Effect.Effect<A, DomainError> => {
    const current = c.actor;
    return current
      ? handler({ ...c, actor: current }, input)
      : Effect.fail(failure("unauthorized", "Please sign in."));
  };

export const systemAdmin = (c: SignedInContext) =>
  Effect.gen(function* () {
    const isAdmin = yield* systemAdministrator(c.env, c.actor);
    if (!isAdmin)
      return yield* failure("forbidden", "Product administrator access required.");
  });

export const workspace = (
  c: ApplicationContext,
  tenantId: string,
  id: string,
) =>
  Effect.gen(function* () {
    const row = yield* inControl(
      c.env,
      Organizations.use((s) => s.findTeam(tenantId, id)),
      Organizations.Live,
    );
    if (!row)
      return yield* failure("not_found", "Workspace not found.");
    return row;
  });

export const permission = (c: SignedInContext, tenantId: string) =>
  inControl(
    c.env,
    Organizations.use((s) => s.authorize(c.actor.userId, tenantId, true)),
    Organizations.Live,
  ).pipe(
    Effect.as(true),
    Effect.catchTag("DomainError", (error) =>
      error.code === "forbidden" ? Effect.succeed(false) : Effect.fail(error),
    ),
  );

export const boot = (c: ApplicationContext, tenantId: string) =>
  Effect.gen(function* () {
    yield* placeTenant(c.env, tenantId, c.env.DEFAULT_SHARD);
    return yield* inTenant(
      c.env,
      tenantId,
      Effect.flatMap(Credits, (s) => s.account()),
      Credits.Live,
    );
  });

export const credit = <A>(
  c: ApplicationContext,
  i: {
    tenantId: string;
  },
  fn: (s: typeof Credits.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Effect.flatMap(Credits, fn), Credits.Live);

export const feature = <A>(
  c: ApplicationContext,
  i: {
    tenantId: string;
  },
  fn: (s: typeof FeatureBoard.Service) => Effect.Effect<A, DomainError>,
) =>
  inTenant(
    c.env,
    i.tenantId,
    Effect.flatMap(FeatureBoard, fn),
    FeatureBoard.Live,
  );
