import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { PageHeader } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatErrorMessage } from "@/lib/errors";
import { AppRoute } from "@/lib/routes";
import { UnsubscribeCommand } from "./queries";

// --- Unsubscribe ---

const UnsubscribeMessage = UiSchema.TaggedEnum({
  ClickedUnsubscribe: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const UnsubscribePage = Html.component({
  name: "UnsubscribePage",
  props: Schema.Struct({
    token: Schema.String,
    orgId: Schema.String,
  }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    done: Schema.Boolean,
    error: Schema.String,
  }),
  message: UnsubscribeMessage,
}).make({
  init: () => ({ busy: false, done: false, error: "" }),
  head: () => [Head.title("Email preferences")],
  update: ($, message) =>
    UnsubscribeMessage.match(message, {
      ClickedUnsubscribe: () =>
        $.evolve({ busy: true, error: "" }).run(
          UnsubscribeCommand.make({
            params: { tenantId: $.props.orgId, token: $.props.token },
          }).pipe(
            Command.match({
              onSuccess: () => UnsubscribeMessage.Succeeded(),
              onFailure: (err) =>
                UnsubscribeMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: () => $.evolve({ busy: false, done: true, error: "" }),
      Failed: ({ message: error }) => $.evolve({ busy: false, error }),
    }),
  view: (h, model) =>
    SimpleAppFrame(
      h,
      { backHref: AppRoute.Home.href(), backLabel: "Back home" },
      PageHeader(h, {
        title: "Email preferences",
        description:
          "Confirm to unsubscribe from organization emails. Owners and administrators still get emails about billing.",
      }),
      h.div.class("mt-6 space-y-4").children(
        model.error
          ? Alert(h, { variant: "destructive" }).children(
              AlertDescription(h).children(model.error),
            )
          : undefined,
        model.done
          ? Alert(h).children(
              AlertDescription(h).children("You have unsubscribed."),
            )
          : Button(h, {
              props: { disabled: model.busy },
              onPress: UnsubscribeMessage.ClickedUnsubscribe(),
            }).children(model.busy ? "Updating..." : "Unsubscribe"),
      ),
    ),
});
