import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { AuthPage } from "@/features/auth/auth-page";
import { DevicePage } from "@/features/auth/device-page";
import { OAuthConsentPage } from "@/features/auth/oauth-consent-page";
import { PasswordRecoveryPage } from "@/features/auth/password-recovery-page";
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
import { AppRoute, type AppRouteValue } from "@/lib/routes";
import { buildOAuthQuery } from "./app-url";

function resolveOAuthQuery(
  rawSearch: string,
  route: Extract<AppRouteValue, { readonly _tag: "OAuthConsent" }>,
): string {
  if (rawSearch.length > 0) return rawSearch;
  const rawBrowserSearch =
    typeof window !== "undefined" &&
    window.location?.pathname === "/authorize" &&
    window.location.search.length > 1
      ? window.location.search.slice(1)
      : "";
  if (rawBrowserSearch.length > 0) return rawBrowserSearch;
  return buildOAuthQuery(route.search);
}

function renderMarketingRoute(h: Html.H<never>, route: AppRouteValue) {
  switch (route._tag) {
    case "Home":
      return LandingPage(h, {});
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
    case "NotFound":
      return NotFoundPage(h, {});
    default:
      return undefined;
  }
}

function renderAuthOrCommunityRoute(
  h: Html.H<never>,
  route: AppRouteValue,
  rawSearch: string,
) {
  switch (route._tag) {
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
    case "Device":
      return DevicePage(h, {
        props: { initialCode: route.search.user_code },
      });
    case "OAuthConsent":
      return OAuthConsentPage(h, {
        props: {
          scope: route.search.scope,
          oauthQuery: resolveOAuthQuery(rawSearch, route),
        },
      });
    case "Invite":
      return InvitePage(h, {
        props: { invitationId: route.params.id },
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
    case "Unsubscribe":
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
    default:
      return NotFoundPage(h, {});
  }
}

export const PublicRouteView = Html.component({
  name: "PublicRouteView",
  props: Schema.Struct({
    route: AppRoute,
    rawSearch: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    renderMarketingRoute(h, h.props.route) ??
    renderAuthOrCommunityRoute(h, h.props.route, h.props.rawSearch),
});
