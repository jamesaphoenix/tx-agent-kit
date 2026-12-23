import { Schema } from "effect";

const decodeEvent = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      message: Schema.String,
      environment: Schema.String,
      tags: Schema.Record(Schema.String, Schema.String),
      exception: Schema.optional(
        Schema.Struct({
          values: Schema.Tuple([Schema.Struct({ type: Schema.String, value: Schema.String })]),
        }),
      ),
    }),
  ),
);

/**
 * A Sentry project for one test. Nothing answers there, so mock `fetch` before using it. Tests that
 * share a project could miss an alert, because a failure is sent once a minute.
 */
export const testSentry = () => {
  const host = `${crypto.randomUUID()}.sentry.test`;
  return {
    dsn: `https://public@${host}/1`,
    /** The alerts among the calls that a mocked `fetch` received, with the title Sentry gives them. */
    alerts: (calls: readonly Parameters<typeof fetch>[]) =>
      calls
        .filter(([url]) => String(url).startsWith(`https://${host}/`))
        .map(([, init]) => {
          const [, , event = ""] = String(init?.body).split("\n");
          const { message, environment, tags, exception } = decodeEvent(event);
          const [cause] = exception?.values ?? [];
          return {
            title: cause ? `${cause.type}: ${cause.value}` : message,
            message,
            environment,
            tags,
          };
        }),
  };
};
