import { project } from "@tx-agent-kit/config";
import type { PostHog, PostHogConfig } from "posthog-js";
import { withoutQuery } from "./address";
import {
  AppRoute,
  isPublicRoute,
  type AppRouteTag,
  type AppRouteValue,
} from "./routes";
import { firstText, readWebEnv } from "./web-env";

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

interface PostHogClient extends Pick<
  PostHog,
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
> {
  readonly init: (key: string, config: Partial<PostHogConfig>) => void;
}

type PostHogLoader = () => Promise<PostHogClient>;

/** Public pages on the way to an account. */
const FUNNEL_PAGES: ReadonlySet<AppRouteTag> = new Set<AppRouteTag>([
  "Pricing",
  "SignUp",
  "SignIn",
  "ForgotPassword",
  "ResetPassword",
  "Invite",
  "OAuthConsent",
  "Device",
]);

/** Everything our own pages keep in their address, such as the token of a reset link. */
const PAGE_PARAMETERS = Object.values(AppRoute.routes).flatMap((route) =>
  Object.keys(route.search),
);

let envOverride: WebPostHogEnv | null = null;
let loaderOverride: PostHogLoader | null = null;

function readWebPostHogEnv(): WebPostHogEnv {
  if (envOverride !== null) {
    return envOverride;
  }
  const env = readWebEnv();
  const key = firstText(env.VITE_POSTHOG_KEY);
  const host = firstText(env.VITE_POSTHOG_HOST);
  return {
    ...(key ? { key } : {}),
    ...(host ? { host } : {}),
    environment: firstText(env.VITE_ENVIRONMENT, env.MODE) ?? "development",
  };
}

let client: PostHogClient | null = null;
let loading: Promise<PostHogClient | null> | null = null;
let identifiedUserId: string | null = null;
let identifiedOrganizationId: string | null | undefined;
let identityGeneration = 0;
let desiredUser: AnalyticsUser | null = null;
let currentRoute: AppRouteValue | null = null;
let replayAllowed: boolean | null = null;
let replayEverEnabled = false;
let replayPausedByUs = false;

/** Replays cost credits, so a visitor is recorded only in the funnel and in the app itself. */
function shouldRecordSessionReplay(): boolean {
  if (desiredUser !== null) return true;
  return (
    currentRoute !== null &&
    (FUNNEL_PAGES.has(currentRoute._tag) || !isPublicRoute(currentRoute))
  );
}

function syncSessionRecording(instance: PostHogClient): void {
  const shouldRecord = shouldRecordSessionReplay();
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

  const initialShouldRecord = shouldRecordSessionReplay();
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
    mask_personal_data_properties: true,
    custom_personal_data_properties: PAGE_PARAMETERS,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "[data-ph-mask]",
      blockSelector: "[data-ph-no-capture]",
      maskCapturedNetworkRequestFn: (request) => ({
        ...request,
        name: withoutQuery(request.name),
      }),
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

function initializeProductAnalytics(): Promise<PostHogClient | null> {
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
  if (user === null) {
    if (identifiedUserId !== null) {
      instance.reset();
      identifiedUserId = null;
      identifiedOrganizationId = null;
    }
    syncSessionRecording(instance);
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
  syncSessionRecording(instance);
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

/** One pageview per page: a filter or a tab in the address does not make another one. */
export function captureProductPageview(route: AppRouteValue): void {
  const path = AppRoute.printPath(route);
  const samePage =
    currentRoute !== null && AppRoute.printPath(currentRoute) === path;
  currentRoute = route;
  if (samePage) {
    return;
  }
  withClient((instance) => {
    instance.capture("$pageview", {
      $current_url: `${window.location.origin}${path}`,
      $pathname: path,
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
  currentRoute = null;
  replayAllowed = null;
  replayEverEnabled = false;
  replayPausedByUs = false;
  envOverride = null;
  loaderOverride = null;
}
