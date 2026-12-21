import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CommandFormView,
  validateFormInput,
} from "@/components/app/command-form";
import { AuthLayout } from "@/components/app/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { localReturnTo } from "@/lib/auth-redirect";
import { AutoFocusMount, FocusElementCommand } from "@/lib/focus";
import { LockKeyholeIcon, UserPlusIcon } from "@/lib/icons";
import {
  RequestPasswordResetCommand,
  ResetPasswordCommand,
  SignInCommand,
  SignInSocialCommand,
  SignUpCommand,
} from "@/queries";
import { AppNavigation, AppRoute } from "@/routes";

const SignInSchema = Schema.Struct({
  email: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  ),
  password: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
});

const SignUpSchema = Schema.Struct({
  name: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(200)),
  ),
  email: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
  ),
  password: Schema.String.pipe(Schema.check(Schema.isMinLength(12))),
});

const AuthMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedEmail: { value: Schema.String },
  UpdatedPassword: { value: Schema.String },
  FocusNextField: { id: Schema.String },
  ClickedSocialSignIn: { provider: Schema.Literals(["google"]) },
  Submitted: {},
  Succeeded: { url: Schema.optional(Schema.String) },
  Failed: { message: Schema.String },
});

export const AuthPage = Html.component({
  name: "AuthPage",
  props: Schema.Struct({
    mode: Schema.Literals(["sign-in", "sign-up"]),
    returnTo: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    name: Schema.String,
    email: Schema.String,
    password: Schema.String,
    error: Schema.String,
    submitting: Schema.Boolean,
  }),
  message: AuthMessage,
}).make({
  init: () => ({
    name: "",
    email: "",
    password: "",
    error: "",
    submitting: false,
  }),
  head: ({ props }) => [
    Head.title(props.mode === "sign-up" ? "Create an account" : "Sign in"),
  ],
  update: ($, message) =>
    AuthMessage.match(message, {
      UpdatedName: ({ value }) => $.evolve({ name: value, error: "" }),
      UpdatedEmail: ({ value }) => $.evolve({ email: value, error: "" }),
      UpdatedPassword: ({ value }) => $.evolve({ password: value, error: "" }),
      FocusNextField: ({ id }) =>
        $.run(FocusElementCommand.make({ id }).pipe(Command.asNoop)),
      ClickedSocialSignIn: ({ provider }) => {
        const origin =
          typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "http://localhost:3310";
        const safePath = localReturnTo($.props.returnTo ?? null, origin);
        const targetPath = safePath === "/org" ? "/dashboard" : safePath;
        return $.evolve({ submitting: true, error: "" }).run(
          SignInSocialCommand.make({
            provider,
            callbackURL: `${origin}${targetPath}`,
          }).pipe(
            Command.match({
              onSuccess: (res) => AuthMessage.Succeeded({ url: res.url }),
              onFailure: (err) => AuthMessage.Failed({ message: err.message }),
            }),
          ),
        );
      },
      Submitted: () => {
        if ($.props.mode === "sign-up") {
          const check = validateFormInput(SignUpSchema, {
            name: $.model.name.trim(),
            email: $.model.email.trim(),
            password: $.model.password,
          });
          if (!check.ok) {
            const focusId =
              $.model.name.trim().length === 0
                ? "auth-name"
                : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($.model.email.trim())
                  ? "auth-email"
                  : "auth-password";
            return $.evolve({
              error:
                $.model.name.trim().length === 0
                  ? "Full name is required."
                  : $.model.password.length < 12
                    ? "Password must be at least 12 characters."
                    : "Please enter a valid email address and password.",
            }).run(FocusElementCommand.make({ id: focusId }).pipe(Command.asNoop));
          }
          return $.evolve({ submitting: true, error: "" }).run(
            SignUpCommand.make(check.value).pipe(
              Command.match({
                onSuccess: (res) => AuthMessage.Succeeded({ url: res.url }),
                onFailure: (err) => AuthMessage.Failed({ message: err.message }),
              }),
            ),
          );
        }

        const check = validateFormInput(SignInSchema, {
          email: $.model.email.trim(),
          password: $.model.password,
        });
        if (!check.ok) {
          const focusId = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
            $.model.email.trim(),
          )
            ? "auth-email"
            : "auth-password";
          return $.evolve({
            error: "Please enter a valid email address and password.",
          }).run(FocusElementCommand.make({ id: focusId }).pipe(Command.asNoop));
        }
        return $.evolve({ submitting: true, error: "" }).run(
          SignInCommand.make(check.value).pipe(
            Command.match({
              onSuccess: (res) => AuthMessage.Succeeded({ url: res.url }),
              onFailure: (err) => AuthMessage.Failed({ message: err.message }),
            }),
          ),
        );
      },
      Succeeded: ({ url }) => {
        if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
          return $.evolve({ submitting: false }).run(
            Router.Load.make({ href: url }).pipe(Command.asNoop),
          );
        }
        const origin =
          typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "http://localhost:3310";
        const safePath = localReturnTo($.props.returnTo ?? null, origin);
        const targetPath = safePath === "/org" ? "/dashboard" : safePath;
        const parsed = AppRoute.parse(targetPath);
        return $.evolve({ submitting: false }).run(
          parsed._tag === "Some"
            ? Router.Retry.make({
                attempt: {
                  _tag: "Navigate",
                  href: targetPath,
                  replace: true,
                },
              }).pipe(Command.asNoop)
            : AppNavigation.Dashboard.replace().pipe(Command.asNoop),
        );
      },
      Failed: ({ message: error }) =>
        $.evolve({ submitting: false, error }),
    }),
  view: (h, model) => {
    const signup = h.props.mode === "sign-up";
    return AuthLayout(
      h,
      {
        title: signup ? "Create an account" : "Sign in",
        description: signup
          ? "Enter your details to get started with your workspace."
          : "Enter your email and password to access your workspace.",
        icon: signup ? UserPlusIcon : LockKeyholeIcon,
        footer: h.span.children(
          signup ? "Already have an account? " : "Do not have an account? ",
          h.a
            .class(
              "font-medium text-foreground underline underline-offset-4 hover:text-primary",
            )
            .attr(
              "href",
              signup
                ? AppRoute.SignIn.href({ search: { returnTo: h.props.returnTo } })
                : AppRoute.SignUp.href({ search: { returnTo: h.props.returnTo } }),
            )
            .children(signup ? "Sign in" : "Create an account"),
        ),
      },
      CommandFormView(
        h,
        {
          submitting: model.submitting,
          submitLabel: signup ? "Create account" : "Sign in",
          submittingLabel: signup ? "Creating account..." : "Signing in...",
          submitSize: "lg",
          submitClass: "h-10 w-full rounded-xl font-medium",
          error: model.error,
          onSubmit: AuthMessage.Submitted(),
        },
        signup
          ? Field(h).children(
              FieldLabel(h).attr("for", "auth-name").children("Full name"),
              Input(h, {
                props: { value: model.name, disabled: model.submitting },
                onUpdate: ({ value }) => AuthMessage.UpdatedName({ value }),
                class: "h-10 rounded-xl px-3.5",
              })
                .attrs({
                  id: "auth-name",
                  name: "name",
                  autocomplete: "name",
                  placeholder: "Your name",
                })
                .onMount(AutoFocusMount({}))
                .on(
                  "keydown",
                  (event) =>
                    event.key === "Enter" && model.email.trim().length === 0
                      ? AuthMessage.FocusNextField({ id: "auth-email" })
                      : undefined,
                  { preventDefault: model.email.trim().length === 0 },
                ),
            )
          : undefined,
        Field(h).children(
          FieldLabel(h).attr("for", "auth-email").children("Email address"),
          Input(h, {
            props: { value: model.email, disabled: model.submitting },
            onUpdate: ({ value }) => AuthMessage.UpdatedEmail({ value }),
            class: "h-10 rounded-xl px-3.5",
          })
            .attrs({
              id: "auth-email",
              name: "email",
              type: "email",
              autocomplete: "email",
              placeholder: "you@example.com",
            })
            .onMount(AutoFocusMount({ enabled: !signup }))
            .on(
              "keydown",
              (event) =>
                event.key === "Enter" && model.password.length === 0
                  ? AuthMessage.FocusNextField({ id: "auth-password" })
                  : undefined,
              { preventDefault: model.password.length === 0 },
            ),
        ),
        Field(h).children(
          h.div.class("flex items-center justify-between gap-3").children(
            FieldLabel(h).attr("for", "auth-password").children("Password"),
            !signup
              ? h.a
                  .class(
                    "text-xs font-medium text-muted-foreground hover:text-primary",
                  )
                  .attr("href", AppRoute.ForgotPassword.href())
                  .children("Forgot password?")
              : undefined,
          ),
          Input(h, {
            props: { value: model.password, disabled: model.submitting },
            onUpdate: ({ value }) => AuthMessage.UpdatedPassword({ value }),
            class: "h-10 rounded-xl px-3.5",
          }).attrs({
            id: "auth-password",
            name: "password",
            type: "password",
            autocomplete: signup ? "new-password" : "current-password",
            placeholder: signup ? "Min. 12 characters" : undefined,
          }),
          signup
            ? FieldDescription(h).children("Use at least 12 characters.")
            : undefined,
        ),
      ),
      h.div
        .class("my-3.5 flex items-center gap-3 text-xs text-muted-foreground")
        .children(
          h.div.class("h-px flex-1 bg-border"),
          h.span.children("or"),
          h.div.class("h-px flex-1 bg-border"),
        ),
      Button(h, {
        variant: "outline",
        size: "lg",
        class: "h-10 w-full rounded-xl font-medium",
      })
        .attrs({
          type: "button",
          disabled: model.submitting ? "" : undefined,
        })
        .on("click", AuthMessage.ClickedSocialSignIn({ provider: "google" }))
        .children(
          h.svg
            .attrs({
              viewBox: "0 0 24 24",
              "aria-hidden": "true",
              class: "size-4 shrink-0",
            })
            .children(
              h.path.attrs({
                fill: "#4285F4",
                d: "M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z",
              }),
              h.path.attrs({
                fill: "#34A853",
                d: "M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z",
              }),
              h.path.attrs({
                fill: "#FBBC05",
                d: "M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z",
              }),
              h.path.attrs({
                fill: "#EA4335",
                d: "M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z",
              }),
            ),
          "Continue with Google",
        ),
    );
  },
});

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

export { AppNavigation };
