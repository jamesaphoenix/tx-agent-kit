import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { SessionQuery, UpdateProfileCommand } from "@/features/auth/queries";

const ProfileMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  Submitted: {},
  Saved: {},
  Failed: { message: Schema.String },
});

export const SettingsProfilePage = Html.component({
  name: "SettingsProfilePage",
  props: Schema.Struct({
    userName: Schema.String,
    userEmail: Schema.String,
  }),
  model: Schema.Struct({
    nameDraft: Schema.NullOr(Schema.String),
    submitting: Schema.Boolean,
    error: Schema.String,
    savedMessage: Schema.String,
  }),
  message: ProfileMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    session: { query: SessionQuery, args: () => ({}) },
  },
}).make({
  init: () => ({
    nameDraft: null,
    submitting: false,
    error: "",
    savedMessage: "",
  }),
  head: () => [Head.title("Profile settings")],
  update: ($, message) =>
    ProfileMessage.match(message, {
      UpdatedName: ({ value }) =>
        $.evolve({ nameDraft: value, error: "", savedMessage: "" }),
      Submitted: () => {
        const current =
          $.queries.session._tag === "Success" && $.queries.session.value
            ? $.queries.session.value.user.name
            : $.props.userName;
        const name = ($.model.nameDraft ?? current).trim();
        if (!name) {
          return $.evolve({ error: "Full name is required." });
        }
        return $.evolve({ submitting: true, error: "", savedMessage: "" }).run(
          UpdateProfileCommand.make({ name }).pipe(
            Command.match({
              onSuccess: () => ProfileMessage.Saved(),
              onFailure: (err) => ProfileMessage.Failed({ message: err.message }),
            }),
          ),
        );
      },
      Saved: () =>
        $.send(
          ToastProvider,
          toast.success({ id: "profile-saved", title: "Profile updated." }),
        ).evolve({
          submitting: false,
          error: "",
          savedMessage: "Profile updated.",
        }),
      Failed: ({ message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "profile-error",
            title: "Could not update profile",
            description: error,
          }),
        ).evolve({ submitting: false, error }),
    }),
  view: (h, model) => {
    const liveName =
      h.queries.session._tag === "Success" && h.queries.session.value
        ? h.queries.session.value.user.name
        : h.props.userName;
    const liveEmail =
      h.queries.session._tag === "Success" && h.queries.session.value
        ? h.queries.session.value.user.email
        : h.props.userEmail;
    const nameValue = model.nameDraft ?? liveName;

    return h.section.class("space-y-6").children(
      PageHeader(h, {
        eyebrow: "Account settings",
        title: "Profile",
        description: "Your details are shared across organizations.",
      }),
      SectionCard(
        h,
        {
          title: "Personal details",
          description: "Update the display name shown to teammates.",
        },
        CommandFormView(
          h,
          {
            submitting: model.submitting,
            submitLabel: "Save changes",
            submittingLabel: "Saving...",
            error: model.error,
            onSubmit: ProfileMessage.Submitted(),
            footerExtra: model.savedMessage
              ? h.span
                  .class("text-xs font-medium text-primary")
                  .children(model.savedMessage)
              : undefined,
          },
          h.div.class("grid gap-5 sm:grid-cols-2").children(
            Field(h).children(
              FieldLabel(h).attr("for", "account-name").children("Full name"),
              Input(h, {
                props: { value: nameValue, disabled: model.submitting },
                onUpdate: ({ value }) => ProfileMessage.UpdatedName({ value }),
              }).attrs({ id: "account-name", autocomplete: "name" }),
            ),
            Field(h).children(
              FieldLabel(h)
                .attr("for", "account-email")
                .children("Email address"),
              Input(h, {
                props: { value: liveEmail, disabled: true },
                class: "bg-muted/40 text-muted-foreground",
              }).attrs({ id: "account-email", readonly: "" }),
              FieldDescription(h).children("Used to sign in to your account."),
            ),
          ),
        ),
      ),
    );
  },
});
