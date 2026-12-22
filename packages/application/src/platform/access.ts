import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { systemAdministrator } from "../authorization";
import type { ApplicationContext, SignedInContext } from "../context";

/** Run a handler that needs the caller, failing as unauthorized when nobody is signed in. */
export const signedIn =
  <I, A>(handler: (c: SignedInContext, input: I) => Effect.Effect<A, DomainError>) =>
  (c: ApplicationContext, input: I): Effect.Effect<A, DomainError> => {
    const current = c.actor;
    return current
      ? handler({ ...c, actor: current }, input)
      : Effect.fail(failure("unauthorized", "Please sign in."));
  };

/** Whether the caller administers the whole product, not just an organization. */
export const isSystemAdmin = (c: SignedInContext) => systemAdministrator(c.env, c.actor);

/** Run a handler only for someone who administers the whole product. */
export const systemAdminOnly = <I, A>(
  handler: (c: SignedInContext, input: I) => Effect.Effect<A, DomainError>,
) =>
  signedIn((c, input: I) =>
    Effect.gen(function* () {
      if (!(yield* isSystemAdmin(c)))
        return yield* failure("forbidden", "Product administrator access required.");
      return yield* handler(c, input);
    }),
  );
