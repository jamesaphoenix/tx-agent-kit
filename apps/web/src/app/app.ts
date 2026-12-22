import { project } from "@tx-agent-kit/config";
import { Cause, Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, ToastProvider } from "@/components/ui/sonner";
import { AuthPage } from "@/features/auth/auth-page";
import { DevicePage } from "@/features/auth/device-page";
import { OAuthConsentPage } from "@/features/auth/oauth-consent-page";
import { PasswordRecoveryPage } from "@/features/auth/password-recovery-page";
import { ModulesQuery, SessionQuery, SignOutCommand } from "@/features/auth/queries";
import { UnsubscribePage } from "@/features/email/unsubscribe-page";
import { EmailFeedbackPage } from "@/features/feedback/email-feedback-page";
import { FeedbackPage } from "@/features/feedback/feedback-page";
import { BlogArticlePage, BlogPage } from "@/features/marketing/blog-page";
import { ChangelogPage } from "@/features/marketing/changelog-page";
import { LandingPage } from "@/features/marketing/landing-page";
import { LegalPage } from "@/features/marketing/legal-page";
import { NotFoundPage } from "@/features/marketing/not-found-page";
import { PricingPage } from "@/features/marketing/pricing-page";
import { InvitePage } from "@/features/organization/invite-page";
import { setActiveTenantId } from "@/lib/edge-client";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon, RefreshCcwIcon } from "@/lib/icons";
import {
  captureProductPageview,
  syncProductAnalyticsIdentity,
} from "@/lib/product-analytics";
import { AppNavigation, AppRoute, isPublicRoute } from "@/lib/routes";
import { syncWebSentryUser } from "@/lib/sentry";
import { buildOAuthQuery, extractRawSearch, routePathForReturnTo } from "./app-url";
import { AuthenticatedApp } from "./workbench";

const AppMessage = UiSchema.TaggedEnum({
  RouteChanged: { route: AppRoute, rawSearch: Schema.String },
  LocationSearchSynced: { rawSearch: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
  SignedOut: {},
  SessionUnauthenticated: {},
  RetriedSession: {},
});

const ClearTenantCommand = Command.make("app/ClearTenant", {}, () =>
  Effect.sync(() => {
    setActiveTenantId(null);
    syncProductAnalyticsIdentity(null);
    syncWebSentryUser(null);
    return Component.noop;
  }),
);

const TrackPageviewCommand = Command.make(
  "app/TrackPageview",
  { args: { pathname: Schema.String, search: Schema.String } },
  ({ pathname, search }) =>
    Effect.sync(() => {
      captureProductPageview(pathname, search);
      return Component.noop;
    }),
);

function currentBrowserPathname(): string {
  return typeof window !== "undefined" && window.location?.pathname
    ? window.location.pathname
    : "/";
}

const RefreshSessionCommand = Command.make("app/RefreshSession", {}, () =>
  SessionQuery.invalidate().pipe(Effect.as(Component.noop)),
);

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    rawSearch: Schema.String,
    theme: Schema.Literals(["light", "dark"]),
  }),
  message: AppMessage,
  queries: {
    session: {
      query: SessionQuery,
      args: ({ model }) => (isPublicRoute(model.route) ? undefined : {}),
      onChange: (result) =>
        result._tag === "Success" && !result.waiting && result.value === null
          ? AppMessage.SessionUnauthenticated()
          : undefined,
    },
    modules: {
      query: ModulesQuery,
      args: ({ model }) => (isPublicRoute(model.route) ? undefined : {}),
    },
  },
}).make({
  init: ($) => {
    const initialBrowserSearch =
      typeof window !== "undefined" && window.location?.search.length > 1
        ? window.location.search.slice(1)
        : "";
    return $.set({
      route: $.props.route,
      rawSearch: initialBrowserSearch,
      theme: "light" as const,
    }).run(
      TrackPageviewCommand.make({
        pathname: currentBrowserPathname(),
        search: initialBrowserSearch,
      }),
    );
  },
  head: ({ model }) => [
    Head.titleTemplate((title) =>
      title.includes(project.name) ? title : `${title} | ${project.name}`,
    ),
    HtmlHead.htmlClass(model.theme === "dark" ? ["dark"] : []),
  ],
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route, location) =>
      AppMessage.RouteChanged({
        route,
        rawSearch: extractRawSearch(location.url),
      }),
    ),
    model.route._tag === "OAuthConsent" &&
      Subscription.make(
        "app/OAuthRawSearch",
        Stream.unwrap(
          Effect.map(Router.Router, (router) =>
            router.changes.pipe(
              Stream.map((location) =>
                AppMessage.LocationSearchSynced({
                  rawSearch: extractRawSearch(location.url),
                }),
              ),
            ),
          ),
        ),
      ),
  ],
  update: ($, message) =>
    AppMessage.match(message, {
      RouteChanged: ({ route, rawSearch }) => {
        const next = $.evolve({ route, rawSearch }).run(
          TrackPageviewCommand.make({
            pathname: currentBrowserPathname(),
            search: rawSearch,
          }),
        );
        if (isPublicRoute(route)) return next;
        const sessionResult = $.queries.session;
        if (
          sessionResult &&
          sessionResult._tag === "Success" &&
          !sessionResult.waiting &&
          sessionResult.value === null
        ) {
          const returnTo = routePathForReturnTo(route);
          return next.run(
            ClearTenantCommand.make({}).pipe(Command.asNoop),
            AppNavigation.SignIn.replace({ search: { returnTo } }).pipe(
              Command.asNoop,
            ),
          );
        }
        return next;
      },
      LocationSearchSynced: ({ rawSearch }) =>
        rawSearch === $.model.rawSearch ? $.model : $.evolve({ rawSearch }),
      ToggledTheme: () =>
        $.evolve({ theme: $.model.theme === "dark" ? "light" : "dark" }),
      RequestedSignOut: () =>
        $.run(
          SignOutCommand.make({}).pipe(
            Command.match({
              onSuccess: () => AppMessage.SignedOut(),
              onFailure: () => AppMessage.SignedOut(),
            }),
          ),
        ),
      SignedOut: () =>
        $.run(
          ClearTenantCommand.make({}).pipe(Command.asNoop),
          AppNavigation.SignIn.replace().pipe(Command.asNoop),
        ),
      SessionUnauthenticated: () => {
        if (isPublicRoute($.model.route)) return $.model;
        const returnTo = routePathForReturnTo($.model.route);
        return $.run(
          ClearTenantCommand.make({}).pipe(Command.asNoop),
          AppNavigation.SignIn.replace({ search: { returnTo } }).pipe(
            Command.asNoop,
          ),
        );
      },
      RetriedSession: () => $.run(RefreshSessionCommand.make({})),
    }),
  view: (h, model) => {
    const route = model.route;

    const renderBody = () => {
      switch (route._tag) {
        case "Home":
          return LandingPage(h, {});
        case "SignIn":
          return AuthPage(h, {
            props: { mode: "sign-in", returnTo: route.search.returnTo },
          });
        case "SignUp":
          return AuthPage(h, {
            props: { mode: "sign-up", returnTo: route.search.returnTo },
          });
        case "ForgotPassword":
          return PasswordRecoveryPage(h, { props: { mode: "forgot" } });
        case "ResetPassword":
          return PasswordRecoveryPage(h, {
            props: { mode: "reset", token: route.search.token },
          });
        case "PublicFeedback":
          return FeedbackPage(h, {
            props: { roadmap: false, embedded: false },
          });
        case "Roadmap":
          return FeedbackPage(h, {
            // Its own key, so a page or search in the feedback does not carry over.
            key: "roadmap",
            props: { roadmap: true, embedded: false },
          });
        case "Blog":
          return BlogPage(h, {});
        case "BlogArticle":
          return BlogArticlePage(h, {});
        case "Pricing":
          return PricingPage(h, {});
        case "Changelog":
          return ChangelogPage(h, {});
        case "Terms":
          return LegalPage(h, { props: { privacy: false } });
        case "Privacy":
          return LegalPage(h, { props: { privacy: true } });
        case "UnsubscribeToken":
          return UnsubscribePage(h, {
            props: {
              token: route.params.token,
              orgId: route.search.org ?? "",
            },
          });
        case "UnsubscribeQuery":
          return UnsubscribePage(h, {
            props: {
              token: route.search.token ?? "",
              orgId: route.search.org ?? "",
            },
          });
        case "EmailFeedback":
          return EmailFeedbackPage(h, {
            props: {
              token: route.search.token,
              initialReason: route.search.reason,
            },
          });
        case "Device":
          return DevicePage(h, {
            props: { initialCode: route.search.user_code },
          });
        case "OAuthConsent": {
          const rawBrowserSearch =
            typeof window !== "undefined" &&
            window.location?.pathname === "/authorize" &&
            window.location.search.length > 1
              ? window.location.search.slice(1)
              : "";
          const oauthQuery =
            model.rawSearch.length > 0
              ? model.rawSearch
              : rawBrowserSearch.length > 0
                ? rawBrowserSearch
                : buildOAuthQuery(route.search);
          return OAuthConsentPage(h, {
            props: {
              scope: route.search.scope,
              oauthQuery,
            },
          });
        }
        case "Invite":
          return InvitePage(h, {
            props: { invitationId: route.params.id },
          });
        case "NotFound":
          return NotFoundPage(h, {});
        default: {
          const sessionResult = h.queries.session;
          if (!sessionResult || sessionResult._tag === "Initial") {
            return h.div
              .class("mx-auto max-w-4xl space-y-4 p-8")
              .attr("aria-busy", "true")
              .children(
                Skeleton(h, { class: "h-10 w-64" }),
                Skeleton(h, { class: "h-48 w-full rounded-xl" }),
              );
          }
          // A failed refetch keeps its previous success, so a signed-in user
          // stays on their page through a transient session error.
          const knownSession = AsyncResult.value(sessionResult);
          if (Option.isNone(knownSession)) {
            const error = AsyncResult.isFailure(sessionResult)
              ? Cause.findErrorOption(sessionResult.cause)
              : Option.none();
            return h.main.class("mx-auto max-w-lg p-8").children(
              Alert(h, { variant: "destructive" }).children(
                Icon(h, AlertCircleIcon),
                AlertTitle(h).children("Unable to check your session"),
                AlertDescription(h).children(
                  Option.match(error, {
                    onNone: () => "Could not reach the sign-in service.",
                    onSome: formatErrorMessage,
                  }),
                ),
                AlertAction(h).children(
                  Button(h, {
                    variant: "outline",
                    size: "xs",
                    onPress: AppMessage.RetriedSession(),
                  }).children(Icon(h, RefreshCcwIcon, { class: "size-3" }), "Retry"),
                ),
              ),
            );
          }
          const session = knownSession.value;
          if (session === null) {
            const returnTo = routePathForReturnTo(route);
            return h.main
              .class("mx-auto max-w-md space-y-4 px-6 py-16 text-center")
              .children(
                h.p
                  .class("text-sm text-muted-foreground")
                  .children("Sign in required to access this workspace."),
                h.a
                  .class("text-sm font-medium underline underline-offset-4")
                  .attr("href", AppRoute.SignIn.href({ search: { returnTo } }))
                  .children("Continue to sign in"),
              );
          }
          const modules =
            h.queries.modules && h.queries.modules._tag === "Success"
              ? [...h.queries.modules.value]
              : [];
          return AuthenticatedApp(h, {
            props: {
              route,
              userId: session.user.id,
              userName: session.user.name,
              userEmail: session.user.email,
              sessionId: session.session.id,
              activeOrganizationId: session.session.activeOrganizationId,
              modules,
              theme: model.theme,
            },
            onEmit: {
              ToggledTheme: () => AppMessage.ToggledTheme(),
              RequestedSignOut: () => AppMessage.RequestedSignOut(),
            },
          });
        }
      }
    };

    return ToastProvider(h, {
      view: (toastProvider) =>
        h.div.class("min-h-svh bg-background text-foreground").children(
          renderBody(),
          Toaster(h, toastProvider, { closeButton: true }),
        ),
    });
  },
});
