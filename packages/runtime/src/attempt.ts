import { Effect } from "effect";
import { fromCause } from "./errors";

/** Wrap an asynchronous vendor API exactly where it enters the Effect program. */
export const attempt = <A>(operation: () => A | PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(operation()),
    catch: fromCause,
  }).pipe(Effect.withSpan("infrastructure.call"));
