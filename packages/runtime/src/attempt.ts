import { Effect } from "effect";
import { fromCause, type DomainError } from "./errors";

/** Runs a call to a database or a vendor. When it fails, the log names the line that made it. */
export const attempt = Effect.fn("infrastructure.call")(function* <A>(
  operation: () => A | PromiseLike<A>,
): Effect.fn.Return<A, DomainError> {
  return yield* Effect.tryPromise({
    try: () => Promise.resolve(operation()),
    catch: fromCause,
  });
});
