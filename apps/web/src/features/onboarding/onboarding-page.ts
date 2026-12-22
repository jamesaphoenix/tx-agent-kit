import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { CreateOrganizationCommand } from "@/features/organization/queries";
import { formatErrorMessage } from "@/lib/errors";
import { AutoFocusMount, FocusElementCommand } from "@/lib/focus";
import { organizationSlug } from "@/lib/organization-form";
import { AppNavigation, AppRoute } from "@/lib/routes";

// --- Organization Onboarding ---

const OnboardingMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedSlug: { value: Schema.String },
  FocusNextField: { id: Schema.String },
  Submitted: {},
  Succeeded: { orgId: Schema.String },
  Failed: { message: Schema.String },
});

export const OnboardingPage = Html.component({
  name: "OnboardingPage",
  model: Schema.Struct({
    name: Schema.String,
    customSlug: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: OnboardingMessage,
}).make({
  init: () => ({ name: "", customSlug: null, busy: false, error: "" }),
  head: () => [Head.title("Create an organization")],
  update: ($, message) =>
    OnboardingMessage.match(message, {
      UpdatedName: ({ value }) => $.evolve({ name: value, error: "" }),
      UpdatedSlug: ({ value }) => $.evolve({ customSlug: value, error: "" }),
      FocusNextField: ({ id }) =>
        $.run(FocusElementCommand.make({ id }).pipe(Command.asNoop)),
      Submitted: () => {
        const name = $.model.name.trim();
        const slug = ($.model.customSlug ?? organizationSlug(name)).trim();
        if (!name || !/^[a-z0-9-]+$/.test(slug)) {
          const focusId = !name ? "org-name" : "org-slug";
          return $.evolve({
            error:
              "Enter an organization name and a lowercase URL slug (letters, numbers, hyphens).",
          }).run(FocusElementCommand.make({ id: focusId }).pipe(Command.asNoop));
        }
        return $.evolve({ busy: true, error: "" }).run(
          CreateOrganizationCommand.make({ payload: { name, slug } }).pipe(
            Command.match({
              onSuccess: (org) => OnboardingMessage.Succeeded({ orgId: org.id }),
              onFailure: (err) =>
                OnboardingMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      Succeeded: ({ orgId }) =>
        $.evolve({ busy: false }).run(
          AppNavigation.Dashboard.replace({ search: { org: orgId } }).pipe(
            Command.asNoop,
          ),
        ),
      Failed: ({ message: error }) => $.evolve({ busy: false, error }),
    }),
  view: (h, model) => {
    const slug = model.customSlug ?? organizationSlug(model.name);
    return SimpleAppFrame(
      h,
      {
        backHref: AppRoute.SettingsProfile.href(),
        backLabel: "Account settings",
      },
      h.div.class("mx-auto max-w-lg space-y-6").children(
        PageHeader(h, {
          title: "Create an organization",
          description:
            "An organization holds your workspaces, members and billing.",
        }),
        SectionCard(
          h,
          {
            title: "Organization details",
            description: "Your first workspace will be created automatically.",
          },
          CommandFormView(
            h,
            {
              submitting: model.busy,
              submitLabel: "Create organization",
              submittingLabel: "Creating organization...",
              submitSize: "lg",
              submitClass: "h-11 w-full rounded-xl font-medium",
              submitDisabled: !model.name.trim() || !slug,
              error: model.error,
              onSubmit: OnboardingMessage.Submitted(),
            },
            Field(h).children(
              FieldLabel(h)
                .attr("for", "org-name")
                .children("Organization name"),
              Input(h, {
                props: { value: model.name, disabled: model.busy },
                onUpdate: ({ value }) =>
                  OnboardingMessage.UpdatedName({ value }),
                class: "h-11 rounded-xl px-3.5",
              })
                .attrs({ id: "org-name", name: "name", placeholder: "Acme" })
                .onMount(AutoFocusMount({}))
                .on(
                  "keydown",
                  (event) =>
                    event.key === "Enter" && slug.length === 0
                      ? OnboardingMessage.FocusNextField({ id: "org-slug" })
                      : undefined,
                  { preventDefault: slug.length === 0 },
                ),
            ),
            Field(h).children(
              FieldLabel(h).attr("for", "org-slug").children("URL name"),
              Input(h, {
                props: { value: slug, disabled: model.busy },
                onUpdate: ({ value }) =>
                  OnboardingMessage.UpdatedSlug({ value }),
                class: "h-11 rounded-xl px-3.5",
              }).attrs({ id: "org-slug", name: "slug", placeholder: "acme" }),
              FieldDescription(h).children(
                "Generated from your organization name. Use lowercase letters, numbers and hyphens.",
              ),
            ),
          ),
        ),
      ),
    );
  },
});
