import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListView, QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Field, FieldLabel } from "@/components/ui/field";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatErrorMessage } from "@/lib/errors";
import { formatEventLabel } from "@/lib/event-label";
import {
  EmailPreferencesQuery,
  EmailPreviewsQuery,
  EmailQuery,
  SetEmailPreferencesCommand,
} from "./queries";

const EmailMessage = UiSchema.TaggedEnum({
  ChangedPreviewsPage: { cursor: Schema.String },
  ToggledSubscription: { checked: Schema.Boolean },
  SavedPreference: {},
  SaveFailed: { message: Schema.String },
});

export const EmailPage = Html.component({
  name: "EmailPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    previewsCursor: Schema.optional(Schema.String),
    busy: Schema.Boolean,
  }),
  message: EmailMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    delivery: {
      query: EmailQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
    previews: {
      query: EmailPreviewsQuery,
      args: ({ props, model }) =>
        props.admin
          ? {
              params: { tenantId: props.tenantId },
              query: { cursor: model.previewsCursor },
            }
          : undefined,
    },
    preferences: {
      query: EmailPreferencesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
  },
}).make({
  init: () => ({ busy: false }),
  head: () => [Head.title("Email")],
  update: ($, message) =>
    EmailMessage.match(message, {
      ChangedPreviewsPage: ({ cursor }) => $.evolve({ previewsCursor: cursor }),
      ToggledSubscription: ({ checked }) =>
        $.evolve({ busy: true }).run(
          SetEmailPreferencesCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { subscribed: checked },
          }).pipe(
            Command.match({
              onSuccess: () => EmailMessage.SavedPreference(),
              onFailure: (err) =>
                EmailMessage.SaveFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      SavedPreference: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "email-pref-saved",
            title: "Email preferences updated.",
          }),
        ).evolve({ busy: false }),
      SaveFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "email-pref-error",
            title: "Could not update email preferences",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) => {
    const subscribed =
      h.queries.preferences._tag === "Success"
        ? !h.queries.preferences.value[0]?.unsubscribedAt
        : true;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Messaging",
        title: "Email",
        description:
          "Manage delivery configuration, preview logs, and recipient subscriptions.",
      }),
      h.queries.delivery !== undefined
        ? QueryView(h, h.queries.delivery, {
            render: (status) =>
              Alert(h).children(
                AlertTitle(h).children(
                  `Delivery mode: ${status.mode.charAt(0).toUpperCase()}${status.mode.slice(1)}`,
                ),
                AlertDescription(h).children(status.message),
              ),
          })
        : undefined,
      SectionCard(
        h,
        {
          title: "Email preferences",
          description:
            "Manage product email subscriptions for recipients in this organization. Owners and administrators always get emails about billing.",
        },
        h.div.class("space-y-4").children(
          Field(h, { orientation: "horizontal" }).children(
            Switch(h, {
              props: { checked: subscribed, disabled: model.busy },
              onToggle: ({ checked }) =>
                EmailMessage.ToggledSubscription({ checked }),
            }).attr("id", "email-subscribed-switch"),
            FieldLabel(h)
              .attr("for", "email-subscribed-switch")
              .children("Subscribed to product emails"),
          ),
          QueryView(h, h.queries.preferences, {
            isEmpty: (rows) => rows.length === 0,
            emptyTitle: "No email preferences recorded",
            render: (rows) =>
              Table(h).children(
                TableHeader(h).children(
                  TableRow(h).children(
                    TableHead(h).children("Recipient"),
                    TableHead(h).children("Status"),
                  ),
                ),
                TableBody(h).children(
                  rows.map((pref) =>
                    TableRow(h)
                      .key(pref.id)
                      .children(
                        TableCell(h).children(pref.recipient),
                        TableCell(h).children(
                          Badge(h, {
                            variant: pref.unsubscribedAt
                              ? "destructive"
                              : "secondary",
                          }).children(
                            pref.unsubscribedAt ? "Unsubscribed" : "Subscribed",
                          ),
                        ),
                      ),
                  ),
                ),
              ),
          }),
        ),
      ),
      h.queries.previews !== undefined
        ? SectionCard(
            h,
            {
              title: "Email previews",
              description: "Messages captured in local preview or delivery log.",
            },
            ListView(h, h.queries.previews, {
              emptyTitle: "No emails sent yet",
              emptyDescription:
                "Invitation and campaign previews appear here once triggered.",
              onPage: (cursor) => EmailMessage.ChangedPreviewsPage({ cursor }),
              render: (rows) =>
                Table(h).children(
                  TableHeader(h).children(
                    TableRow(h).children(
                      TableHead(h).children("Recipient"),
                      TableHead(h).children("Subject"),
                      TableHead(h).children("Status"),
                    ),
                  ),
                  TableBody(h).children(
                    rows.map((send) =>
                      TableRow(h)
                        .key(send.id)
                        .children(
                          TableCell(h).children(send.recipient),
                          TableCell(h).children(formatEventLabel(send.subject)),
                          TableCell(h).children(
                            Badge(h, {
                              variant: "secondary",
                              class: "capitalize",
                            }).children(send.status),
                          ),
                        ),
                    ),
                  ),
                ),
            }),
          )
        : undefined,
    );
  },
});
