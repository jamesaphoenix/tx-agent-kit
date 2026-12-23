import { failure, fromCause } from "@tx-agent-kit/runtime";
import type { DomainErrorCode } from "@tx-agent-kit/runtime/errors";
import { isAPIError } from "better-auth/api";
import { Effect } from "effect";

/** What the caller did wrong, by the status that Better Auth gives it. */
const REFUSALS: ReadonlyMap<number, DomainErrorCode> = new Map([
  [400, "invalid"],
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "not_found"],
  [409, "conflict"],
]);

/** Calls Better Auth. A refusal goes to the caller in its words, and all else is a failure of ours. */
export const callAuth = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (error) => {
      if (!isAPIError(error)) return fromCause(error);
      const code = REFUSALS.get(error.statusCode);
      return code ? failure(code, error.message) : fromCause(error);
    },
  }).pipe(Effect.withSpan("infrastructure.call"));
