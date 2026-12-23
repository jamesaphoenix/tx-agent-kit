import type * as Sentry from "@sentry/browser";
import type { WebSettings } from "@tx-agent-kit/application/api";
import { project } from "@tx-agent-kit/config";
import { withoutQuery } from "./address";
import { webSettings } from "./web-settings";

interface SentryClient extends Pick<
  typeof Sentry,
  "setTag" | "setUser" | "captureException"
> {
  readonly init: (options: Sentry.BrowserOptions) => void;
}

type SentryLoader = () => Promise<SentryClient>;

let settingsOverride: WebSettings | null = null;
let loaderOverride: SentryLoader | null = null;
let sentryClient: SentryClient | null = null;
let loading: Promise<SentryClient | null> | null = null;
let desiredUserId: string | null = null;

export function initializeWebSentry(): Promise<boolean> {
  if (sentryClient) {
    return Promise.resolve(true);
  }
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (loading) {
    return loading.then((loaded) => loaded !== null);
  }

  loading = (async () => {
    try {
      const settings = settingsOverride ?? (await webSettings);
      if (!settings.sentryDsn && !settings.spotlight) return null;
      const mod: SentryClient = loaderOverride
        ? await loaderOverride()
        : await import("@sentry/browser");
      mod.init({
        ...(settings.sentryDsn ? { dsn: settings.sentryDsn } : {}),
        environment: settings.environment,
        ...(settings.release ? { release: settings.release } : {}),
        tracesSampleRate: 0.1,
        ...(settings.spotlight ? { spotlight: true } : {}),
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
  readonly settings?: WebSettings | null;
  readonly loader?: SentryLoader | null;
}): void {
  if (options.settings !== undefined) {
    settingsOverride = options.settings;
  }
  if (options.loader !== undefined) {
    loaderOverride = options.loader;
  }
}

export function _resetWebSentryForTest(): void {
  sentryClient = null;
  loading = null;
  desiredUserId = null;
  settingsOverride = null;
  loaderOverride = null;
}
