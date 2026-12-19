import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { QueryView } from "@/components/app/query-view";
import { PageHeader, SectionCard } from "@/components/app/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { formatErrorMessage } from "@/lib/errors";
import {
  EmailPreferencesQuery,
  NotificationsQuery,
  ReadNotificationCommand,
  SetEmailPreferencesCommand,
} from "@/queries";

function formatNotificationTitle(raw: string): string {
  const match = /^([a-z][a-z0-9_-]*):\s*([a-z0-9_ -]+)$/.exec(raw.trim());
  if (!match) return raw;
  const domain = match[1]!;
  const action = match[2]!.replaceAll("_", " ").trim();
  const label = action.includes(" ") ? action : `${domain} ${action}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const NotificationsMessage = UiSchema.TaggedEnum({
  ToggledEmailSubscription: { checked: Schema.Boolean },
  ClickedReadToggle: { id: Schema.String, read: Schema.Boolean },
  ActionSucceeded: { text: Schema.String },
  ActionFailed: { message: Schema.String },
});

export const NotificationsPage = Html.component({
  name: "NotificationsPage",
  props: Schema.Struct({ tenantId: Schema.String }),
  model: Schema.Struct({ busy: Schema.Boolean }),
  message: NotificationsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    list: {
      query: NotificationsQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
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
      h.queries.list._tag === "Success"
        ? h.queries.list.value.filter((item) => !item.readAt).length
        : 0;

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
        QueryView(h, h.queries.list, {
          isEmpty: (rows) => rows.length === 0,
          emptyTitle: "You are all caught up",
          emptyDescription: "New notifications will appear here.",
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
                          .children(formatNotificationTitle(item.title)),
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
