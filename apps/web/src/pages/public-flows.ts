import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/app/command-form";
import { SimpleAppFrame } from "@/components/app/page-shell";
import { PageHeader, SectionCard } from "@/components/app/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatErrorMessage } from "@/lib/errors";
import { AutoFocusMount, FocusElementCommand } from "@/lib/focus";
import { organizationSlug } from "@/lib/organization-form";
import {
  AcceptInvitationCommand,
  ConsentOAuthCommand,
  CreateOrganizationCommand,
  SessionQuery,
  UnsubscribeCommand,
  VerifyDeviceCodeCommand,
} from "@/queries";
import { AppNavigation, AppRoute } from "@/routes";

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
        description: "Confirm to unsubscribe from organization emails.",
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
