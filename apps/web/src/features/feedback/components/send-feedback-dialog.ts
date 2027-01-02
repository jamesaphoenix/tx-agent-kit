import { Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/overlays/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { MessageCircleIcon } from "@/lib/icons";
import { getSessionReplayUrl } from "@/lib/product-analytics";
import { SubmitFeedbackReportCommand } from "../queries";

const ReportCategorySchema = Schema.Literals([
  "bug",
  "feedback",
  "feature_request",
]);

interface WindowWithPostHog extends Window {
  readonly posthog?: {
    readonly get_session_replay_url?: () => string | null | undefined;
  };
}

function captureViewport(): string | undefined {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return undefined;
  if (width <= 0 || height <= 0) return undefined;
  return `${width}x${height}`;
}

function captureReplayUrl(): string | undefined {
  const { posthog: ph }: WindowWithPostHog = window;
  const rawReplay =
    getSessionReplayUrl() ??
    (typeof ph?.get_session_replay_url === "function"
      ? ph.get_session_replay_url()
      : undefined);
  if (typeof rawReplay !== "string") return undefined;
  const trimmed = rawReplay.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1000) : undefined;
}

function captureClientContext(): {
  readonly route?: string;
  readonly viewport?: string;
  readonly posthogReplayUrl?: string;
} {
  if (typeof window === "undefined") return {};
  const pathname = window.location?.pathname ?? "";
  const search = window.location?.search ?? "";
  const route = pathname ? `${pathname}${search}`.slice(0, 500) : undefined;
  const viewport = captureViewport();
  const posthogReplayUrl = captureReplayUrl();
  return {
    ...(route !== undefined ? { route } : {}),
    ...(viewport !== undefined ? { viewport } : {}),
    ...(posthogReplayUrl !== undefined ? { posthogReplayUrl } : {}),
  };
}

const SendFeedbackMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChangedCategory: { category: ReportCategorySchema },
  UpdatedMessage: { value: Schema.String },
  Submitted: {},
  Succeeded: {},
  Failed: { message: Schema.String },
});

export const SendFeedbackDialog = Html.component({
  name: "SendFeedbackDialog",
  props: Schema.Struct({
    compact: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    category: ReportCategorySchema,
    message: Schema.String,
    submitting: Schema.Boolean,
    error: Schema.String,
  }),
  message: SendFeedbackMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
}).make({
  init: () => ({
    open: false,
    category: "feedback" as const,
    message: "",
    submitting: false,
    error: "",
  }),
  update: ($, message) =>
    SendFeedbackMessage.match(message, {
      Opened: () => $.evolve({ open: true, error: "" }),
      Closed: () => $.evolve({ open: false, error: "" }),
      ChangedCategory: ({ category }) => $.evolve({ category, error: "" }),
      UpdatedMessage: ({ value }) => $.evolve({ message: value, error: "" }),
      Submitted: () => {
        const trimmed = $.model.message.trim();
        if (!trimmed) {
          return $.evolve({ error: "Please enter your feedback message." });
        }
        const ctx = captureClientContext();
        return $.evolve({ submitting: true, error: "" }).run(
          SubmitFeedbackReportCommand.make({
            payload: {
              category: $.model.category,
              message: trimmed,
              ...ctx,
            },
          }).pipe(
            Command.match({
              onSuccess: () => SendFeedbackMessage.Succeeded(),
              onFailure: (err) =>
                SendFeedbackMessage.Failed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      Succeeded: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "send-feedback-success",
            title: "Feedback sent",
            description: "Thanks for sharing this with the team.",
          }),
        ).evolve({
          open: false,
          message: "",
          category: "feedback" as const,
          submitting: false,
          error: "",
        }),
      Failed: ({ message: error }) =>
        $.evolve({ submitting: false, error }),
    }),
  view: (h, model) =>
    Dialog(h, {
      key: "send-feedback-dialog",
      props: { open: model.open },
      onEmit: {
        RequestedOpen: () => SendFeedbackMessage.Opened(),
        RequestedClose: () => SendFeedbackMessage.Closed(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.children(
          Button(h, {
            variant: "ghost",
            size: h.props.compact ? "xs" : "sm",
            class: h.props.compact
              ? "h-6 gap-1 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
              : "w-full justify-start text-muted-foreground",
            element: dialog.trigger(h.button),
          }).children(
            Icon(h, MessageCircleIcon, {
              class: h.props.compact ? "size-3" : "size-4",
            }),
            "Send feedback",
          ),
          DialogContent(h, dialog, { class: "sm:max-w-md" }).children(
            DialogHeader(h).children(
              DialogTitle(h, dialog).children("Send feedback"),
              DialogDescription(h, dialog).children(
                "Report a bug, suggest a feature, or share a note. Your current route and viewport are attached automatically.",
              ),
            ),
            h.form
              .class("space-y-4")
              .on("submit", SendFeedbackMessage.Submitted(), {
                preventDefault: true,
              })
              .children(
                model.error
                  ? Alert(h, { variant: "destructive" }).children(
                      AlertDescription(h).children(model.error),
                    )
                  : undefined,
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "in-app-feedback-category")
                    .children("Category"),
                  NativeSelect(h, {
                    value: model.category,
                    disabled: model.submitting,
                    onChange: ({ value }) =>
                      SendFeedbackMessage.ChangedCategory({
                        category:
                          value === "bug" || value === "feature_request"
                            ? value
                            : "feedback",
                      }),
                  })
                    .attrs({
                      id: "in-app-feedback-category",
                      "aria-label": "Feedback category",
                    })
                    .children(
                      NativeSelectOption(h)
                        .attr("value", "feedback")
                        .children("General feedback"),
                      NativeSelectOption(h)
                        .attr("value", "bug")
                        .children("Bug report"),
                      NativeSelectOption(h)
                        .attr("value", "feature_request")
                        .children("Feature request"),
                    ),
                ),
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "in-app-feedback-message")
                    .children("Message"),
                  Textarea(h, {
                    props: {
                      value: model.message,
                      disabled: model.submitting,
                    },
                    onUpdate: ({ value }) =>
                      SendFeedbackMessage.UpdatedMessage({ value }),
                  }).attrs({
                    id: "in-app-feedback-message",
                    "aria-label": "Feedback message",
                    placeholder: "What happened, or what would help?",
                  }),
                ),
                DialogFooter(h, dialog, { showCloseButton: true }).children(
                  Button(h, {
                    props: { type: "submit", disabled: model.submitting },
                  }).children(model.submitting ? "Sending..." : "Submit report"),
                ),
              ),
          ),
        ),
    }),
});
