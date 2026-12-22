import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { PageHeader } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AppRoute } from "@/lib/routes";
import { SessionQuery, VerifyDeviceCodeCommand } from "./queries";

// --- Device Authorization ---

const DeviceMessage = UiSchema.TaggedEnum({
  UpdatedCode: { value: Schema.String },
  Submitted: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const DevicePage = Html.component({
  name: "DevicePage",
  props: Schema.Struct({ initialCode: Schema.optional(Schema.String) }),
  model: Schema.Struct({
    code: Schema.String,
    busy: Schema.Boolean,
    done: Schema.Boolean,
    error: Schema.String,
  }),
  message: DeviceMessage,
  queries: {
    session: { query: SessionQuery, args: () => ({}) },
  },
}).make({
  init: ($) => ({
    code: $.props.initialCode ?? "",
    busy: false,
    done: false,
    error: "",
  }),
  head: () => [Head.title("Authorize your CLI")],
  update: ($, message) =>
    DeviceMessage.match(message, {
      UpdatedCode: ({ value }) => $.evolve({ code: value, error: "" }),
      Submitted: () =>
        $.evolve({ busy: true, error: "" }).run(
          VerifyDeviceCodeCommand.make({ userCode: $.model.code.trim() }).pipe(
            Command.match({
              onSuccess: () => DeviceMessage.Succeeded(),
              onFailure: (err) => DeviceMessage.Failed({ message: err.message }),
            }),
          ),
        ),
      Succeeded: () => $.evolve({ busy: false, done: true, error: "" }),
      Failed: ({ message: error }) => $.evolve({ busy: false, error }),
    }),
  view: (h, model) => {
    const authed =
      h.queries.session._tag === "Success" && h.queries.session.value !== null;
    const trimmedCode = model.code.trim();
    const deviceReturnTo = trimmedCode
      ? `/device?user_code=${encodeURIComponent(trimmedCode)}`
      : "/device";
    return SimpleAppFrame(
      h,
      { backHref: AppRoute.Dashboard.href(), backLabel: "Back to app" },
      PageHeader(h, {
        title: "Authorize your CLI",
        description: "Approve only a code shown in a terminal you control.",
      }),
      h.div.class("mt-6 max-w-lg").children(
        !authed
          ? h.a
              .class(buttonVariants())
              .attr(
                "href",
                AppRoute.SignIn.href({ search: { returnTo: deviceReturnTo } }),
              )
              .children("Sign in first")
          : model.done
            ? Alert(h).children(
                AlertDescription(h).children(
                  "CLI authorized. Return to your terminal.",
                ),
              )
            : CommandFormView(
                h,
                {
                  submitting: model.busy,
                  submitLabel: "Authorize CLI",
                  submittingLabel: "Authorizing...",
                  error: model.error,
                  onSubmit: DeviceMessage.Submitted(),
                },
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "device-code")
                    .children("Code shown in your terminal"),
                  Input(h, {
                    props: { value: model.code, disabled: model.busy },
                    onUpdate: ({ value }) =>
                      DeviceMessage.UpdatedCode({ value }),
                  }).attrs({ id: "device-code", name: "code" }),
                ),
              ),
      ),
    );
  },
});
