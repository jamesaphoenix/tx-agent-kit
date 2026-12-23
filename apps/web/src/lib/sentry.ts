import type * as Sentry from "@sentry/browser";
import { project } from "@tx-agent-kit/config";
import { withoutQuery } from "./address";
import { firstText, readWebEnv } from "./web-env";

export interface WebSentryEnv {
  readonly dsn?: string;
  readonly environment: string;
  readonly spotlight: boolean;
}

interface SentryClient extends Pick<
  typeof Sentry,
  "setTag" | "setUser" | "captureException"
> {
  readonly init: (options: Sentry.BrowserOptions) => void;
}

type SentryLoader = () => Promise<SentryClient>;

let envOverride: WebSentryEnv | null = null;
let loaderOverride: SentryLoader | null = null;
let sentryClient: SentryClient | null = null;
let loading: Promise<SentryClient | null> | null = null;
let desiredUserId: string | null = null;

function readWebSentryEnv(): WebSentryEnv {
  if (envOverride !== null) {
    return envOverride;
  }
  const env = readWebEnv();
  const dsn = firstText(env.VITE_SENTRY_DSN);
  return {
    ...(dsn ? { dsn } : {}),
    environment:
      firstText(
        env.VITE_SENTRY_ENVIRONMENT,
        env.VITE_ENVIRONMENT,
        env.MODE,
      ) ?? "development",
    spotlight: env.VITE_SENTRY_SPOTLIGHT?.trim().toLowerCase() === "true",
  };
}

export function isWebSentryConfigured(): boolean {
  const env = readWebSentryEnv();
  return typeof env.dsn === "string" || env.spotlight;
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
      const mod: SentryClient = loaderOverride
        ? await loaderOverride()
        : await import("@sentry/browser");
      mod.init({
        ...(env.dsn ? { dsn: env.dsn } : {}),
        environment: env.environment,
        tracesSampleRate: 0.1,
        ...(env.spotlight ? { spotlight: true } : {}),
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: false,
        },
        // `urlQueryParams` does not reach the addresses below.
        beforeBreadcrumb: (breadcrumb) => {
          const data = breadcrumb.data ?? {};
          for (const name of ["url", "from", "to"]) {
            if (typeof data[name] === "string") data[name] = withoutQuery(data[name]);
          }
          return breadcrumb;
        },
        beforeSend: (event) => {
          // An error without a stack names the page as its file.
          for (const { stacktrace } of event.exception?.values ?? []) {
            for (const frame of stacktrace?.frames ?? []) {
              if (frame.filename) frame.filename = withoutQuery(frame.filename);
            }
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
