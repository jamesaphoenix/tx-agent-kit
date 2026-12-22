import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { PageHeader } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { SessionQuery } from "@/features/auth/queries";
import { formatErrorMessage } from "@/lib/errors";
import { AppNavigation, AppRoute } from "@/lib/routes";
import { AcceptInvitationCommand } from "./queries";

// --- Invitation Acceptance ---

const InviteMessage = UiSchema.TaggedEnum({
  ClickedAccept: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const InvitePage = Html.component({
  name: "InvitePage",
  props: Schema.Struct({ invitationId: Schema.String }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: InviteMessage,
  queries: {
    session: { query: SessionQuery, args: () => ({}) },
  },
}).make({
  init: () => ({ busy: false, error: "" }),
  head: () => [Head.title("Join your team")],
  update: ($, message) =>
    InviteMessage.match(message, {
      ClickedAccept: () =>
        $.evolve({ busy: true, error: "" }).run(
          AcceptInvitationCommand.make({
            params: { id: $.props.invitationId },
          }).pipe(
            Command.match({
              onSuccess: () => InviteMessage.Succeeded(),
              onFailure: (err) =>
                InviteMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: () =>
        $.evolve({ busy: false }).run(
          AppNavigation.Dashboard.replace().pipe(Command.asNoop),
        ),
      Failed: ({ message: error }) => $.evolve({ busy: false, error }),
    }),
  view: (h, model) => {
    const authed =
      h.queries.session._tag === "Success" && h.queries.session.value !== null;
    const returnTo = AppRoute.Invite.href({
      params: { id: h.props.invitationId },
    });
    return SimpleAppFrame(
      h,
      { backHref: AppRoute.Home.href(), backLabel: "Back home" },
      PageHeader(h, {
        title: "Join your team",
        description: "Accept your organization invitation to get started.",
      }),
      h.div.class("mt-6 space-y-4").children(
        model.error
          ? Alert(h, { variant: "destructive" }).children(
              AlertDescription(h).children(model.error),
            )
          : undefined,
        authed
          ? Button(h, {
              props: { disabled: model.busy },
              onPress: InviteMessage.ClickedAccept(),
            }).children(model.busy ? "Accepting..." : "Accept invitation")
          : h.div.class("space-y-4").children(
              h.p
                .class("text-sm text-muted-foreground")
                .children("Sign in or register with the invited email address."),
              h.div.class("flex gap-3").children(
                h.a
                  .class(buttonVariants())
                  .attr("href", AppRoute.SignIn.href({ search: { returnTo } }))
                  .children("Sign in"),
                h.a
                  .class(buttonVariants({ variant: "secondary" }))
                  .attr("href", AppRoute.SignUp.href({ search: { returnTo } }))
                  .children("Create account"),
              ),
            ),
      ),
    );
  },
});
