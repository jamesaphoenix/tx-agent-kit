import { Schema } from "effect";

const Text = Schema.optionalKey(Schema.String);

/** The build-time variables the browser app reads. Vite types them as `any`, so they are decoded once here. */
const WebEnvSchema = Schema.Struct({
  MODE: Text,
  VITE_ENVIRONMENT: Text,
  VITE_POSTHOG_KEY: Text,
  VITE_POSTHOG_HOST: Text,
  VITE_SENTRY_DSN: Text,
  VITE_SENTRY_ENVIRONMENT: Text,
  VITE_SENTRY_SPOTLIGHT: Text,
});

const decodeWebEnv = Schema.decodeUnknownSync(WebEnvSchema);

export const readWebEnv = () => decodeWebEnv(import.meta.env);

/** The first value that is set and not blank, trimmed. */
export const firstText = (
  ...values: ReadonlyArray<string | undefined>
): string | undefined =>
  values.map((value) => value?.trim()).find((value) => value);
