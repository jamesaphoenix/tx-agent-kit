import { project } from "@tx-agent-kit/config";
import type { PostHog } from "posthog-js";

export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export type ProductEventProperties = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export interface AnalyticsUser {
  readonly userId: string;
  readonly email: string;
  readonly organizationId?: string | null;
}

export interface WebPostHogEnv {
  readonly key?: string;
  readonly host?: string;
  readonly environment: string;
}

type PostHogClient = Pick<
  PostHog,
  | "init"
  | "capture"
  | "identify"
  | "group"
  | "resetGroups"
  | "reset"
  | "register"
  | "has_opted_out_capturing"
  | "get_session_id"
  | "get_session_replay_url"
  | "startSessionRecording"
  | "stopSessionRecording"
  | "sessionRecordingStarted"
>;

type PostHogLoader = () => Promise<PostHogClient>;

/**
 * Funnel and authenticated-app prefixes eligible for PostHog session replay
 * before sign-in. Logged-out public website, marketing, SEO, legal and
 * unsubscribe routes stay excluded so Replay Vision credits go strictly to
 * conversion and product workflows.
 */
const REPLAY_FUNNEL_AND_APP_PREFIXES = [
  "/pricing",
  "/sign-up",
  "/sign-in",
  "/forgot-password",
  "/reset-password",
  "/invite",
  "/authorize",
  "/device",
  "/oauth",
  "/onboarding",
  "/dashboard",
  "/features",
  "/feedback-admin",
  "/credits",
  "/billing",
  "/notifications",
  "/email",
  "/campaigns",
  "/automations",
  "/native-jobs",
  "/audit",
  "/data",
  "/settings",
  "/admin",
  "/app",
  "/org",
  "/account",
] as const;

const matchesPathPrefix = (pathname: string, prefix: string): boolean =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export function isSessionReplayAllowedPath(pathname: string): boolean {
  const normalized = pathname.toLowerCase().replace(/\/+$/u, "") || "/";
  return REPLAY_FUNNEL_AND_APP_PREFIXES.some((prefix) =>
    matchesPathPrefix(normalized, prefix),
  );
}

function shouldRecordSessionReplay(
  pathname: string,
  hasUser: boolean,
): boolean {
  return hasUser || isSessionReplayAllowedPath(pathname);
}

let envOverride: WebPostHogEnv | null = null;
let loaderOverride: PostHogLoader | null = null;

function readWebPostHogEnv(): WebPostHogEnv {
  if (envOverride !== null) {
    return envOverride;
  }
  const metaEnv = import.meta.env as Record<string, string | boolean | undefined>;
  const rawKey =
    typeof metaEnv.VITE_POSTHOG_KEY === "string"
      ? metaEnv.VITE_POSTHOG_KEY.trim()
      : "";
  const rawHost =
    typeof metaEnv.VITE_POSTHOG_HOST === "string"
      ? metaEnv.VITE_POSTHOG_HOST.trim()
      : "";
  const rawEnvironment =
    typeof metaEnv.VITE_ENVIRONMENT === "string" && metaEnv.VITE_ENVIRONMENT.trim().length > 0
      ? metaEnv.VITE_ENVIRONMENT.trim()
      : typeof metaEnv.MODE === "string" && metaEnv.MODE.trim().length > 0
        ? metaEnv.MODE.trim()
        : "development";
  return {
    ...(rawKey.length > 0 ? { key: rawKey } : {}),
    ...(rawHost.length > 0 ? { host: rawHost } : {}),
    environment: rawEnvironment,
  };
}

let client: PostHogClient | null = null;
let loading: Promise<PostHogClient | null> | null = null;
let identifiedUserId: string | null = null;
let identifiedOrganizationId: string | null | undefined;
let identityGeneration = 0;
let desiredUser: AnalyticsUser | null = null;
let lastPageviewKey: string | null = null;
let currentReplayPathname: string | null = null;
let replayAllowed: boolean | null = null;
let replayEverEnabled = false;
let replayPausedByUs = false;

function currentBrowserLocation(): {
  readonly origin: string;
  readonly pathname: string;
} {
  if (typeof window === "undefined") {
    return { origin: "", pathname: "/" };
  }
  return {
    origin: window.location?.origin ?? "",
    pathname: window.location?.pathname ?? "/",
  };
}

function syncSessionRecording(instance: PostHogClient, pathname: string): void {
  const shouldRecord = shouldRecordSessionReplay(pathname, desiredUser !== null);
  if (shouldRecord === replayAllowed) {
    return;
  }
  if (shouldRecord) {
    if (!replayEverEnabled || replayPausedByUs) {
      replayPausedByUs = false;
      replayEverEnabled = true;
      instance.startSessionRecording();
    }
  } else {
    replayPausedByUs =
      replayAllowed === true && instance.sessionRecordingStarted();
    instance.stopSessionRecording();
  }
  replayAllowed = shouldRecord;
}

export function isProductAnalyticsConfigured(): boolean {
  return typeof readWebPostHogEnv().key === "string";
}

async function loadClient(): Promise<PostHogClient | null> {
  const env = readWebPostHogEnv();
  if (!env.key || typeof window === "undefined") {
    return null;
  }

  const posthog: PostHogClient = loaderOverride
    ? await loaderOverride()
    : (await import("posthog-js")).default;

  const initialPathname =
    currentReplayPathname ?? currentBrowserLocation().pathname;
  const initialShouldRecord = shouldRecordSessionReplay(
    initialPathname,
    desiredUser !== null,
  );
  replayAllowed = initialShouldRecord;
  replayEverEnabled = initialShouldRecord;
  replayPausedByUs = false;

  posthog.init(env.key, {
    api_host: env.host ?? DEFAULT_POSTHOG_HOST,
    capture_pageview: false,
    capture_pageleave: true,
    disable_session_recording: !initialShouldRecord,
    autocapture: true,
    capture_exceptions: true,
    persistence: "localStorage+cookie",
    person_profiles: "identified_only",
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "[data-ph-mask]",
      blockSelector: "[data-ph-no-capture]",
    },
    loaded: (instance) => {
      instance.register({
        environment: env.environment,
        app: `${project.slug}-web`,
      });
    },
  });

  return posthog;
}

export function initializeProductAnalytics(): Promise<PostHogClient | null> {
  if (client) {
    return Promise.resolve(client);
  }
  if (loading) {
    return loading;
  }

  loading = (async () => {
    try {
      client = await loadClient();
      return client;
    } catch {
      client = null;
      return null;
    } finally {
      loading = null;
    }
  })();

  return loading;
}

function applyProductAnalyticsIdentity(instance: PostHogClient): void {
  const user = desiredUser;
  const pathname = currentReplayPathname ?? currentBrowserLocation().pathname;
  if (user === null) {
    if (identifiedUserId !== null) {
      instance.reset();
      identifiedUserId = null;
      identifiedOrganizationId = null;
    }
    syncSessionRecording(instance, pathname);
    return;
  }
  if (identifiedUserId !== user.userId) {
    if (identifiedUserId !== null) {
      instance.reset();
      identifiedUserId = null;
      identifiedOrganizationId = null;
    }
    instance.identify(user.userId, { email: user.email });
    identifiedUserId = user.userId;
  }
  const organizationId = user.organizationId ?? null;
  if (organizationId !== identifiedOrganizationId) {
    if (organizationId === null) {
      instance.resetGroups();
    } else {
      instance.group("organization", organizationId);
    }
    identifiedOrganizationId = organizationId;
  }
  syncSessionRecording(instance, pathname);
}

function withClient(operation: (instance: PostHogClient) => void): void {
  if (!isProductAnalyticsConfigured()) {
    return;
  }
  const generation = identityGeneration;
  void (async () => {
    const instance = await initializeProductAnalytics();
    if (!instance || generation !== identityGeneration) {
      return;
    }
    try {
      applyProductAnalyticsIdentity(instance);
      operation(instance);
    } catch {
      // Analytics must never break application flows.
    }
  })();
}

export function captureProductEvent(
  event: string,
  properties?: ProductEventProperties,
): void {
  withClient((instance) => {
    instance.capture(event, properties ? { ...properties } : undefined);
  });
}

export function captureProductPageview(pathname: string, search: string): void {
  currentReplayPathname = pathname;
  const normalizedSearch =
    search.length > 0 && !search.startsWith("?") ? `?${search}` : search;
  const key = `${pathname}${normalizedSearch}`;
  if (key === lastPageviewKey) {
    return;
  }
  lastPageviewKey = key;
  const { origin } = currentBrowserLocation();
  withClient((instance) => {
    syncSessionRecording(instance, pathname);
    instance.capture("$pageview", {
      $current_url: `${origin}${pathname}${normalizedSearch}`,
    });
  });
}

export function syncProductAnalyticsIdentity(user: AnalyticsUser | null): void {
  if (
    desiredUser !== null &&
    (user === null ||
      desiredUser.userId !== user.userId ||
      (desiredUser.organizationId ?? null) !== (user.organizationId ?? null))
  ) {
    identityGeneration += 1;
  }
  desiredUser = user;
  withClient(() => undefined);
}

export function getSessionReplayUrl(): string | null {
  if (!client) {
    return null;
  }
  try {
    if (!client.sessionRecordingStarted()) {
      return null;
    }
    const url = client.get_session_replay_url();
    return typeof url === "string" && url.trim().length > 0 ? url.trim() : null;
  } catch {
    return null;
  }
}

export function _setProductAnalyticsTestOverrides(options: {
  readonly env?: WebPostHogEnv | null;
  readonly loader?: PostHogLoader | null;
}): void {
  if (options.env !== undefined) {
    envOverride = options.env;
  }
  if (options.loader !== undefined) {
    loaderOverride = options.loader;
  }
}

export function _resetProductAnalyticsForTest(): void {
  client = null;
  loading = null;
  identifiedUserId = null;
  identifiedOrganizationId = undefined;
  identityGeneration = 0;
  desiredUser = null;
  lastPageviewKey = null;
  currentReplayPathname = null;
  replayAllowed = null;
  replayEverEnabled = false;
  replayPausedByUs = false;
  envOverride = null;
  loaderOverride = null;
}
