import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { AuthLayout } from "@/components/shared/public-shell";
import { buttonVariants } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AutoFocusMount } from "@/lib/focus";
import { LockKeyholeIcon } from "@/lib/icons";
import { AppRoute } from "@/lib/routes";
import { RequestPasswordResetCommand, ResetPasswordCommand } from "./queries";

const RecoveryMessage = UiSchema.TaggedEnum({
  UpdatedValue: { value: Schema.String },
  Submitted: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const PasswordRecoveryPage = Html.component({
  name: "PasswordRecoveryPage",
  props: Schema.Struct({
    mode: Schema.Literals(["forgot", "reset"]),
    token: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    value: Schema.String,
    submitting: Schema.Boolean,
    done: Schema.Boolean,
    error: Schema.String,
  }),
  message: RecoveryMessage,
}).make({
  init: () => ({ value: "", submitting: false, done: false, error: "" }),
  head: ({ props }) => [
    Head.title(
      props.mode === "reset" ? "Set a new password" : "Reset your password",
    ),
  ],
  update: ($, message) =>
    RecoveryMessage.match(message, {
      UpdatedValue: ({ value }) => $.evolve({ value, error: "" }),
      Submitted: () => {
        if ($.props.mode === "reset") {
          if ($.model.value.length < 12) {
            return $.evolve({
              error: "New password must be at least 12 characters.",
            });
          }
          return $.evolve({ submitting: true, error: "" }).run(
            ResetPasswordCommand.make({
              token: $.props.token ?? "",
              newPassword: $.model.value,
            }).pipe(
              Command.match({
                onSuccess: () => RecoveryMessage.Succeeded(),
                onFailure: (err) => RecoveryMessage.Failed({ message: err.message }),
              }),
            ),
          );
        }

        const email = $.model.value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return $.evolve({ error: "Enter a valid email address." });
        }
        const origin =
          typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "http://localhost:3310";
        return $.evolve({ submitting: true, error: "" }).run(
          RequestPasswordResetCommand.make({
            email,
            redirectTo: `${origin}${AppRoute.ResetPassword.href()}`,
          }).pipe(
            Command.match({
              onSuccess: () => RecoveryMessage.Succeeded(),
              onFailure: (err) => RecoveryMessage.Failed({ message: err.message }),
            }),
          ),
        );
      },
      Succeeded: () => $.evolve({ submitting: false, done: true, error: "" }),
      Failed: ({ message: error }) =>
        $.evolve({ submitting: false, error }),
    }),
  view: (h, model) => {
    const reset = h.props.mode === "reset";
    return AuthLayout(
      h,
      {
        title: reset ? "Set a new password" : "Reset your password",
        description: reset
          ? "Choose a password with at least 12 characters."
          : "Enter your email and we will send you a reset link.",
        icon: LockKeyholeIcon,
        backHref: AppRoute.SignIn.href(),
        backLabel: "Sign in",
        footer: h.a
          .class("font-medium text-foreground underline underline-offset-4 hover:text-primary")
          .attr("href", AppRoute.SignIn.href())
          .children("Back to sign in"),
      },
      model.done
        ? h.div.class("space-y-5").children(
            h.p
              .class(
                "rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm leading-6",
              )
              .children(
                reset
                  ? "Your password has been updated."
                  : "If an account uses this email, you will receive a password reset link.",
              ),
            reset
              ? h.a
                  .class(buttonVariants({ size: "lg", className: "h-11 w-full rounded-xl font-medium" }))
                  .attr("href", AppRoute.SignIn.href())
                  .children("Sign in")
              : undefined,
          )
        : CommandFormView(
            h,
            {
              submitting: model.submitting,
              submitLabel: reset ? "Update password" : "Send reset link",
              submittingLabel: "Sending...",
              submitSize: "lg",
              submitClass: "h-11 w-full rounded-xl font-medium",
              error: model.error,
              onSubmit: RecoveryMessage.Submitted(),
            },
            Field(h).children(
              FieldLabel(h)
                .attr("for", "recovery-field")
                .children(reset ? "New password" : "Email address"),
              Input(h, {
                props: { value: model.value, disabled: model.submitting },
                onUpdate: ({ value }) => RecoveryMessage.UpdatedValue({ value }),
                class: "h-11 rounded-xl px-3.5",
              })
                .attrs({
                  id: "recovery-field",
                  type: reset ? "password" : "email",
                  placeholder: reset ? "Min. 12 characters" : "you@example.com",
                })
                .onMount(AutoFocusMount({})),
            ),
          ),
    );
  },
});
