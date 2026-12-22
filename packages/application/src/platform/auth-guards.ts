import { noActiveSubscriptionSql } from "@tx-agent-kit/billing";
import { Organizations } from "@tx-agent-kit/organization";
import { failure } from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";

/** Cross-domain guards also cover callers using Better Auth's own endpoints. */
export class AuthGuards extends Context.Service<AuthGuards>()(
  "@tx-agent-kit/application/platform/auth-guards/AuthGuards",
  {
    make: Effect.gen(function* () {
      const organizations = yield* Organizations;
      return {
        deleteOrganization: (organizationId: string, userId: string) =>
          Effect.gen(function* () {
            // Parent-first deletion preserves owner guards during cascades.
            const deleted = yield* organizations.deleteAsOwner(
              organizationId,
              userId,
              noActiveSubscriptionSql(organizationId),
            );
            if (!deleted.length)
              return yield* failure(
                  "conflict",
                  "An owner must cancel the subscription before deleting this organization.",
                );
          }),
        removeMember: (current: {
          id: string;
          role: string;
          organizationId: string;
        }) =>
          Effect.gen(function* () {
            if (current.role.split(",").includes("owner"))
              return yield* failure(
                  "conflict",
                  "Transfer ownership before removing an owner.",
                );
            const others = yield* organizations.listMembers(
              current.organizationId,
            );
            if (
              current.role.split(",").includes("admin") &&
              !others.some(
                (row) =>
                  row.id !== current.id &&
                  row.role
                    .split(",")
                    .some((role) => role === "owner" || role === "admin"),
              )
            )
              return yield* failure(
                  "conflict",
                  "The last administrator cannot be removed.",
                );
          }),
        updateRole: (currentRole: string, newRole: string) =>
          currentRole.split(",").includes("owner") &&
          !newRole.split(",").includes("owner")
            ? Effect.fail(
                failure(
                  "conflict",
                  "Use ownership transfer to change an owner.",
                ),
              )
            : Effect.void,
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
