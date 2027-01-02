import { Organizations } from "@domains/organization";
import {
  controlDbLayer,
  failure,
  provideScoped,
  shardBindings,
  type Actor,
  type ControlDatabase,
  type Database,
  type DatabaseBinding,
  type DatabaseEnv,
  type DomainError,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Tenancy, type TenantPlacement } from "@domains/tenancy";
import { Effect, Layer } from "effect";
import type { Auth } from "./auth";
import type { OperationContract } from "./contract";
import { makeApplicationLayer } from "./layers";

export { run } from "@tx-agent-kit/runtime";
export type { Actor } from "@tx-agent-kit/runtime";

export const authorize = (
  env: AppEnv,
  actor: Actor | undefined,
  tenantId: string,
  admin = false,
) =>
  Effect.gen(function* () {
    if (!actor)
      return yield* failure("unauthorized", "Please sign in to continue.");
    if (actor.keyTenantId && actor.keyTenantId !== tenantId)
      return yield* failure("forbidden", "This API key belongs to another organization.");
    return yield* inControl(
      env,
      Organizations.use((s) => s.authorize(actor.userId, tenantId, admin)),
      Organizations.Live,
    );
  });

/** Ask this first about an ID that nobody has checked: `resolveTenant` reports an unknown one as a failure of ours. */
export const hasTenant = (env: DatabaseEnv, tenantId: string) =>
  provideScoped(
    Tenancy.use((s) => s.has(tenantId)),
    Tenancy.live(env.CONTROL_DB, shardBindings(env)),
  );

export const resolveTenant = (env: DatabaseEnv, tenantId: string) =>
  provideScoped(
    Tenancy.use((s) => s.resolve(tenantId)),
    Tenancy.live(env.CONTROL_DB, shardBindings(env)),
  );

export const placeTenant = (
  env: DatabaseEnv,
  tenantId: string,
  shard: string,
) =>
  provideScoped(
    Tenancy.use((s) => s.place(tenantId, shard)),
    Tenancy.live(env.CONTROL_DB, shardBindings(env)),
  );

export const inTenantDatabase = <A, R>(
  target: {
    readonly env: DatabaseEnv;
    readonly database: DatabaseBinding;
    readonly tenantId: string;
  },
  program: Effect.Effect<A, DomainError, R>,
  services: Layer.Layer<R, never, Database>,
) =>
  provideScoped(
    program,
    makeApplicationLayer(
      services,
      target.env.CONTROL_DB,
      target.database,
      target.tenantId,
    ),
  );

export const withTenantLayer = <A, R>(
  env: DatabaseEnv,
  tenantId: string,
  services: Layer.Layer<R, never, Database>,
  program: (
    placement: TenantPlacement,
    database: DatabaseBinding,
  ) => Effect.Effect<A, DomainError, R>,
) =>
  Effect.gen(function* () {
    const { placement, database } = yield* resolveTenant(env, tenantId);
    return yield* inTenantDatabase(
      { env, database, tenantId },
      program(placement, database),
      services,
    );
  });

export const inTenant = <A, R>(
  env: DatabaseEnv,
  tenantId: string,
  program: Effect.Effect<A, DomainError, R>,
  services: Layer.Layer<R, never, Database>,
) => withTenantLayer(env, tenantId, services, () => program);

export const inControl = <A, R>(
  env: AppEnv,
  program: Effect.Effect<A, DomainError, R>,
  services: Layer.Layer<R, never, ControlDatabase>,
) =>
  provideScoped(
    program,
    Layer.fresh(services.pipe(Layer.provide(controlDbLayer(env.CONTROL_DB)))),
  );

export interface ApplicationContext {
  env: AppEnv;
  auth: Auth;
  policyCatalog: readonly OperationContract[];
  actor?: Actor;
}

/** The context a handler receives once a signed-in actor has been proven present. */
export interface SignedInContext extends ApplicationContext {
  actor: Actor;
}

export const authorizeWorkspace = (
  env: AppEnv,
  actor: Actor | undefined,
  scope: {
    readonly tenantId: string;
    readonly workspaceId: string;
    readonly existingMembership?: { readonly role: string };
  },
) =>
  Effect.gen(function* () {
    const { tenantId, workspaceId, existingMembership } = scope;
    const membership =
      existingMembership ?? (yield* authorize(env, actor, tenantId));
    if (!actor)
      return yield* failure("unauthorized", "Please sign in to continue.");
    return yield* inControl(
      env,
      Effect.gen(function* () {
        const organizations = yield* Organizations;
        const workspace = yield* organizations.findTeam(tenantId, workspaceId);
        if (!workspace)
          return yield* failure("not_found", "Workspace not found.");
        if (
          membership.role
            .split(",")
            .some((role) => role === "owner" || role === "admin")
        )
          return workspace;
        const assignment = yield* organizations.findTeamMember(
          workspaceId,
          actor.userId,
        );
        if (!assignment)
          return yield* failure("forbidden", "You are not assigned to this workspace.");
        return workspace;
      }),
      Organizations.Live,
    );
  });
