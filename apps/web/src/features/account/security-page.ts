import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import {
  ChangePasswordCommand,
  RevokeSessionCommand,
  SessionsListQuery,
} from "@/features/auth/queries";

const SecurityMessage = UiSchema.TaggedEnum({
  UpdatedCurrentPassword: { value: Schema.String },
  UpdatedNewPassword: { value: Schema.String },
  SubmittedPassword: {},
  ClickedRevokeSession: { token: Schema.String },
  Succeeded: { text: Schema.String, resetPassword: Schema.Boolean },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const SettingsSecurityPage = Html.component({
  name: "SettingsSecurityPage",
  props: Schema.Struct({ currentSessionId: Schema.String }),
  model: Schema.Struct({
    currentPassword: Schema.String,
    newPassword: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: SecurityMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    sessions: { query: SessionsListQuery, args: () => ({}) },
  },
}).make({
  init: () => ({
    currentPassword: "",
    newPassword: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("Security & sessions")],
  update: ($, message) =>
    SecurityMessage.match(message, {
      UpdatedCurrentPassword: ({ value }) =>
        $.evolve({ currentPassword: value, error: "" }),
      UpdatedNewPassword: ({ value }) =>
        $.evolve({ newPassword: value, error: "" }),
      SubmittedPassword: () => {
        if (!$.model.currentPassword || $.model.newPassword.length < 12) {
          return $.evolve({
            error:
              "Enter your current password and a new password of at least 12 characters.",
          });
        }
        return $.evolve({ busy: true, error: "" }).run(
          ChangePasswordCommand.make({
            currentPassword: $.model.currentPassword,
            newPassword: $.model.newPassword,
          }).pipe(
            Command.match({
              onSuccess: () =>
                SecurityMessage.Succeeded({
                  text: "Password updated. Other devices have been signed out.",
                  resetPassword: true,
                }),
              onFailure: (err) =>
                SecurityMessage.FormFailed({ message: err.message }),
            }),
          ),
        );
      },
      ClickedRevokeSession: ({ token }) =>
        $.evolve({ busy: true }).run(
          RevokeSessionCommand.make({ token }).pipe(
            Command.match({
              onSuccess: () =>
                SecurityMessage.Succeeded({
                  text: "Session signed out.",
                  resetPassword: false,
                }),
              onFailure: (err) => SecurityMessage.Failed({ message: err.message }),
            }),
          ),
        ),
      Succeeded: ({ text, resetPassword }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `sec-${text}`, title: text }),
        ).evolve({
          busy: false,
          error: "",
          ...(resetPassword ? { currentPassword: "", newPassword: "" } : {}),
        }),
      FormFailed: ({ message: error }) => $.evolve({ busy: false, error }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "sec-error",
            title: "Security update failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) =>
    h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Account security",
        title: "Security & sessions",
        description: "Change your password and manage signed-in devices.",
      }),
      SectionCard(
        h,
        {
          title: "Password",
          description:
            "Use at least 12 characters. Changing your password signs out other devices.",
        },
        CommandFormView(
          h,
          {
            submitting: model.busy,
            submitLabel: "Update password",
            submittingLabel: "Updating...",
            error: model.error,
            onSubmit: SecurityMessage.SubmittedPassword(),
          },
          h.div.class("grid gap-4 sm:grid-cols-2").children(
            Field(h).children(
              FieldLabel(h)
                .attr("for", "current-password")
                .children("Current password"),
              Input(h, {
                props: { value: model.currentPassword, disabled: model.busy },
                onUpdate: ({ value }) =>
                  SecurityMessage.UpdatedCurrentPassword({ value }),
              }).attrs({
                id: "current-password",
                type: "password",
                autocomplete: "current-password",
              }),
            ),
            Field(h).children(
              FieldLabel(h)
                .attr("for", "new-password")
                .children("New password"),
              Input(h, {
                props: { value: model.newPassword, disabled: model.busy },
                onUpdate: ({ value }) =>
                  SecurityMessage.UpdatedNewPassword({ value }),
              }).attrs({
                id: "new-password",
                type: "password",
                autocomplete: "new-password",
              }),
            ),
          ),
        ),
      ),
      SectionCard(
        h,
        {
          title: "Active sessions",
          description: "Devices currently signed in to your account.",
        },
        QueryView(h, h.queries.sessions, {
          isEmpty: (rows) => rows.length === 0,
          emptyTitle: "No active sessions",
          render: (rows) =>
            h.ul.class("divide-y divide-border").children(
              rows.map((sess) => {
                const isCurrent = sess.id === h.props.currentSessionId;
                return h.li
                  .key(sess.id)
                  .class(
                    "flex flex-wrap items-center justify-between gap-3 py-3",
                  )
                  .children(
                    h.div.children(
                      h.p
                        .class("text-sm font-medium")
                        .children(isCurrent ? "This device" : "Browser session"),
                      h.p
                        .class("text-xs text-muted-foreground")
                        .children(
                          `Last active ${new Date(sess.updatedAt).toLocaleString()}`,
                        ),
                    ),
                    isCurrent
                      ? Badge(h, { variant: "secondary" }).children("Current")
                      : Button(h, {
                          size: "sm",
                          variant: "outline",
                          props: { disabled: model.busy },
                          onPress: SecurityMessage.ClickedRevokeSession({
                            token: sess.token,
                          }),
                        }).children("Sign out"),
                  );
              }),
            ),
        }),
      ),
    ),
});
