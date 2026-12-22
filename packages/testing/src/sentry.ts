import { Schema } from "effect";

/** A made-up Sentry project. Nothing answers there, so mock `fetch` before using it. */
export const TEST_SENTRY_DSN = "https://public@sentry.example.test/1";

const decodeEvent = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      environment: Schema.String,
      exception: Schema.Struct({
        values: Schema.Tuple([
          Schema.Struct({ type: Schema.String, value: Schema.String }),
        ]),
      }),
      tags: Schema.Record(Schema.String, Schema.String),
    }),
  ),
);

/** The reports for `TEST_SENTRY_DSN` among the calls a mocked `fetch` received. */
export const sentryReports = (calls: readonly Parameters<typeof fetch>[]) =>
  calls
    .filter(([url]) => String(url).startsWith("https://sentry.example.test/"))
    .map(([, init]) => {
      const [, , event = ""] = String(init?.body).split("\n");
      const { environment, exception, tags } = decodeEvent(event);
      return { ...exception.values[0], environment, tags };
    });
