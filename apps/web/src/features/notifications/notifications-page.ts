import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import {
  EmailPreferencesQuery,
  SetEmailPreferencesCommand,
} from "@/features/email/queries";
import { formatErrorMessage } from "@/lib/errors";
import { formatEventLabel } from "@/lib/event-label";
import { NotificationsQuery, ReadNotificationCommand } from "./queries";

const NotificationsMessage = UiSchema.TaggedEnum({
  ChangedPage: { cursor: Schema.String },
  ToggledEmailSubscription: { checked: Schema.Boolean },
  ClickedReadToggle: { id: Schema.String, read: Schema.Boolean },
  ActionSucceeded: { text: Schema.String },
  ActionFailed: { message: Schema.String },
});

export const NotificationsPage = Html.component({
  name: "NotificationsPage",
  props: Schema.Struct({ tenantId: Schema.String }),
  model: Schema.Struct({
    cursor: Schema.optional(Schema.String),
    busy: Schema.Boolean,
  }),
  message: NotificationsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    list: {
      query: NotificationsQuery,
      args: ({ props, model }) => ({
        params: { tenantId: props.tenantId },
        query: { cursor: model.cursor },
      }),
    },
    // Only the total matters here: the feed shows one page.
    unread: {
      query: NotificationsQuery,
      args: ({ props }) => ({
        params: { tenantId: props.tenantId },
        query: { limit: 1, includeTotal: true, filters: { readAt: { isNull: true } } },
      }),
    },
    preferences: {
      query: EmailPreferencesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
  },
}).make({
  init: () => ({ busy: false }),
  head: () => [Head.title("Notifications")],
  update: ($, message) =>
    NotificationsMessage.match(message, {
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      ToggledEmailSubscription: ({ checked }) =>
        $.evolve({ busy: true }).run(
          SetEmailPreferencesCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { subscribed: checked },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NotificationsMessage.ActionSucceeded({
                  text: "Email preference saved.",
                }),
              onFailure: (err) =>
                NotificationsMessage.ActionFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      ClickedReadToggle: ({ id, read }) =>
        $.evolve({ busy: true }).run(
          ReadNotificationCommand.make({
            params: { tenantId: $.props.tenantId, id },
            payload: { read },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NotificationsMessage.ActionSucceeded({
                  text: read ? "Marked as read." : "Marked as unread.",
                }),
              onFailure: (err) =>
                NotificationsMessage.ActionFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      ActionSucceeded: ({ text }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `notif-${text}`, title: text }),
        ).evolve({ busy: false }),
      ActionFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "notif-error",
            title: "Notification update failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) => {
    const subscribed =
      h.queries.preferences._tag === "Success"
        ? !h.queries.preferences.value[0]?.unsubscribedAt
        : true;
    const unreadCount =
      h.queries.unread._tag === "Success" ? (h.queries.unread.value.total ?? 0) : 0;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Inbox",
        title: "Notifications",
        description: `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}.`,
      }),
      SectionCard(
        h,
        {
          title: "Delivery preferences",
          description: "Control whether organization notifications are emailed to you.",
        },
        Field(h, { orientation: "horizontal" }).children(
          Switch(h, {
            props: { checked: subscribed, disabled: model.busy },
            onToggle: ({ checked }) =>
              NotificationsMessage.ToggledEmailSubscription({ checked }),
          }).attr("id", "email-notifications-toggle"),
          FieldLabel(h)
            .attr("for", "email-notifications-toggle")
            .children("Email notifications"),
        ),
      ),
      SectionCard(
        h,
        {
          title: "Notification feed",
          description: "Recent events for your account in this organization.",
        },
        ListView(h, h.queries.list, {
          emptyTitle: "You are all caught up",
          emptyDescription: "New notifications will appear here.",
          onPage: (cursor) => NotificationsMessage.ChangedPage({ cursor }),
          render: (rows) =>
            h.ul.class("divide-y divide-border").children(
              rows.map((item) =>
                h.li
                  .key(item.id)
                  .class("flex flex-wrap items-center justify-between gap-3 py-4")
                  .children(
                    h.div.class("space-y-1").children(
                      h.div.class("flex items-center gap-2").children(
                        !item.readAt
                          ? h.span.class("size-2 shrink-0 rounded-full bg-primary")
                          : undefined,
                        h.span
                          .class("text-sm font-medium")
                          .children(formatEventLabel(item.title)),
                        !item.readAt
                          ? Badge(h, { variant: "default" }).children("Unread")
                          : Badge(h, { variant: "secondary" }).children("Read"),
                      ),
                      h.p
                        .class("text-xs text-muted-foreground")
                        .children(new Date(item.createdAt).toLocaleString()),
                    ),
                    Button(h, {
                      size: "sm",
                      variant: "secondary",
                      props: { disabled: model.busy },
                      onPress: NotificationsMessage.ClickedReadToggle({
                        id: item.id,
                        read: !item.readAt,
                      }),
                    }).children(item.readAt ? "Mark unread" : "Mark read"),
                  ),
              ),
            ),
        }),
      ),
    );
  },
});
