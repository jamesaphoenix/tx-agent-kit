import { Effect, Option, Predicate, Schema } from "effect";
import { fromCause, type DomainError } from "./errors";

const decodeQuery = Schema.decodeUnknownOption(Schema.Struct({ sql: Schema.String }));

/** The SQL of a Drizzle query. It has `$1` or `?` where a value goes, so it holds no data. */
const sqlOf = <Pending>(pending: Pending) =>
  Predicate.hasProperty(pending, "toSQL") && Predicate.isFunction(pending.toSQL)
    ? decodeQuery(Reflect.apply(pending.toSQL, pending, []))
    : Option.none();

/** Runs a call to a database or a vendor. When it fails, the log names the line that made it. */
export const attempt = Effect.fn("infrastructure.call")(function* <A>(
  operation: () => A | PromiseLike<A>,
): Effect.fn.Return<A, DomainError> {
  const span = yield* Effect.orDie(Effect.currentSpan);
  return yield* Effect.tryPromise({
    try: () => {
      const pending = operation();
      const query = sqlOf(pending);
      if (Option.isSome(query)) span.attribute("db.query.text", query.value.sql);
      return Promise.resolve(pending);
    },
    catch: fromCause,
  });
});
