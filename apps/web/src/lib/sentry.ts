import { project } from "@tx-agent-kit/config";

export interface WebSentryEnv {
  readonly dsn?: string;
  readonly environment: string;
  readonly spotlight: boolean;
}

interface SentryBrowserModule {
  readonly init: (options: {
    readonly dsn?: string;
    readonly environment: string;
    readonly sendDefaultPii: boolean;
    readonly tracesSampleRate: number;
    readonly spotlight?: boolean;
    readonly beforeSend?: <T extends { readonly request?: { url?: string } }>(
      event: T,
    ) => T;
  }) => void;
  readonly setTag: (key: string, value: string) => void;
  readonly setUser: (user: { readonly id: string } | null) => void;
  readonly captureException: (
    error: Error,
    context?: { readonly tags?: Readonly<Record<string, string>> },
  ) => string;
}

type SentryLoader = () => Promise<SentryBrowserModule>;

let envOverride: WebSentryEnv | null = null;
let loaderOverride: SentryLoader | null = null;
let sentryClient: SentryBrowserModule | null = null;
let loading: Promise<SentryBrowserModule | null> | null = null;
let desiredUserId: string | null = null;

function readWebSentryEnv(): WebSentryEnv {
  if (envOverride !== null) {
    return envOverride;
  }
  const metaEnv = import.meta.env as Record<string, string | boolean | undefined>;
  const rawDsn =
    typeof metaEnv.VITE_SENTRY_DSN === "string"
      ? metaEnv.VITE_SENTRY_DSN.trim()
      : "";
  const rawEnvironment =
    typeof metaEnv.VITE_SENTRY_ENVIRONMENT === "string" &&
    metaEnv.VITE_SENTRY_ENVIRONMENT.trim().length > 0
      ? metaEnv.VITE_SENTRY_ENVIRONMENT.trim()
      : typeof metaEnv.VITE_ENVIRONMENT === "string" &&
          metaEnv.VITE_ENVIRONMENT.trim().length > 0
        ? metaEnv.VITE_ENVIRONMENT.trim()
        : typeof metaEnv.MODE === "string" && metaEnv.MODE.trim().length > 0
          ? metaEnv.MODE.trim()
          : "development";
  const spotlight =
    typeof metaEnv.VITE_SENTRY_SPOTLIGHT === "string" &&
    metaEnv.VITE_SENTRY_SPOTLIGHT.trim().toLowerCase() === "true";

  return {
    ...(rawDsn.length > 0 ? { dsn: rawDsn } : {}),
    environment: rawEnvironment,
    spotlight,
  };
}

export function isWebSentryConfigured(): boolean {
  const env = readWebSentryEnv();
  return typeof env.dsn === "string" || env.spotlight;
}

function stripUrlQuery(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.split(/[?#]/u, 1)[0] ?? rawUrl;
  }
}

export function initializeWebSentry(): Promise<boolean> {
  if (sentryClient) {
    return Promise.resolve(true);
  }
  if (!isWebSentryConfigured() || typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (loading) {
    return loading.then((loaded) => loaded !== null);
  }

  const env = readWebSentryEnv();
  loading = (async () => {
    try {
      const mod: SentryBrowserModule = loaderOverride
        ? await loaderOverride()
        : await import("@sentry/browser");
      mod.init({
        ...(env.dsn ? { dsn: env.dsn } : {}),
        environment: env.environment,
        sendDefaultPii: false,
        tracesSampleRate: 0.1,
        ...(env.spotlight ? { spotlight: true } : {}),
        beforeSend: (event) => {
          if (event.request && typeof event.request.url === "string") {
            event.request.url = stripUrlQuery(event.request.url);
          }
          return event;
        },
      });
      mod.setTag("app", `${project.slug}-web`);
      if (desiredUserId !== null) {
        mod.setUser({ id: desiredUserId });
      }
      sentryClient = mod;
      return mod;
    } catch {
      sentryClient = null;
      return null;
    } finally {
      loading = null;
    }
  })();

  return loading.then((loaded) => loaded !== null);
}

export function syncWebSentryUser(userId: string | null): void {
  desiredUserId = userId;
  if (!sentryClient) {
    return;
  }
  try {
    sentryClient.setUser(userId !== null ? { id: userId } : null);
  } catch {
    // Error reporting must never disrupt UI state.
  }
}

export function captureWebException(
  error: Error,
  tags?: Readonly<Record<string, string>>,
): void {
  if (!isWebSentryConfigured()) {
    return;
  }
  void initializeWebSentry().then((ready) => {
    if (!ready || !sentryClient) {
      return;
    }
    try {
      sentryClient.captureException(error, tags ? { tags } : undefined);
    } catch {
      // Never rethrow from telemetry capture.
    }
  });
}

export function _setWebSentryTestOverrides(options: {
  readonly env?: WebSentryEnv | null;
  readonly loader?: SentryLoader | null;
}): void {
  if (options.env !== undefined) {
    envOverride = options.env;
  }
  if (options.loader !== undefined) {
    loaderOverride = options.loader;
  }
}

export function _resetWebSentryForTest(): void {
  sentryClient = null;
  loading = null;
  desiredUserId = null;
  envOverride = null;
  loaderOverride = null;
}
