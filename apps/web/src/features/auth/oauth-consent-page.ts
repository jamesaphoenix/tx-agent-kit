import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { PageHeader } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { AppRoute } from "@/lib/routes";
import { ConsentOAuthCommand, SessionQuery } from "./queries";

// --- OAuth Consent ---

const ConsentMessage = UiSchema.TaggedEnum({
  ClickedDecision: { accept: Schema.Boolean },
  Succeeded: { url: Schema.optional(Schema.String) },
  Failed: { message: Schema.String },
});

export const OAuthConsentPage = Html.component({
  name: "OAuthConsentPage",
  props: Schema.Struct({
    scope: Schema.optional(Schema.String),
    oauthQuery: Schema.String,
  }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    done: Schema.Boolean,
    error: Schema.String,
  }),
  message: ConsentMessage,
  queries: {
    session: { query: SessionQuery, args: () => ({}) },
  },
}).make({
  init: () => ({ busy: false, done: false, error: "" }),
  head: () => [Head.title("Authorize an integration")],
  update: ($, message) =>
    ConsentMessage.match(message, {
      ClickedDecision: ({ accept }) =>
        $.evolve({ busy: true, error: "" }).run(
          ConsentOAuthCommand.make({
            accept,
            oauthQuery: $.props.oauthQuery,
          }).pipe(
            Command.match({
              onSuccess: (res) => ConsentMessage.Succeeded({ url: res.url }),
              onFailure: (err) =>
                ConsentMessage.Failed({ message: err.message }),
            }),
          ),
        ),
      Succeeded: ({ url }) =>
        url
          ? $.evolve({ busy: false, done: true }).run(
              Router.Load.make({ href: url }).pipe(Command.asNoop),
            )
          : $.evolve({ busy: false, done: true }),
      Failed: ({ message: error }) => $.evolve({ busy: false, error }),
    }),
  view: (h, model) => {
    const authed =
      h.queries.session._tag === "Success" && h.queries.session.value !== null;
    const consentReturnTo = h.props.oauthQuery
      ? `/authorize?${h.props.oauthQuery}`
      : "/authorize";
    return SimpleAppFrame(
      h,
      { backHref: AppRoute.Dashboard.href(), backLabel: "Back to app" },
      PageHeader(h, {
        title: "Authorize an integration",
        description:
          "Organization permissions still apply. Approve only an integration you recognize.",
      }),
      h.div.class("mt-6 max-w-lg space-y-4").children(
        model.error
          ? Alert(h, { variant: "destructive" }).children(
              AlertDescription(h).children(model.error),
            )
          : undefined,
        !authed
          ? h.a
              .class(buttonVariants())
              .attr(
                "href",
                AppRoute.SignIn.href({ search: { returnTo: consentReturnTo } }),
              )
              .children("Sign in first")
          : h.div.class("space-y-4").children(
              h.p.class("text-sm text-muted-foreground").children(
                `This integration requests: ${h.props.scope ?? "access to your account"}.`,
              ),
              h.div.class("flex gap-3").children(
                Button(h, {
                  props: { disabled: model.busy },
                  onPress: ConsentMessage.ClickedDecision({ accept: true }),
                }).children("Approve"),
                Button(h, {
                  variant: "secondary",
                  props: { disabled: model.busy },
                  onPress: ConsentMessage.ClickedDecision({ accept: false }),
                }).children("Deny"),
              ),
            ),
      ),
    );
  },
});
