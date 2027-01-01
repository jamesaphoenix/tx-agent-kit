import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/overlays/alert-dialog";
import { Button } from "@/components/ui/button";

export const ConfirmActionEvents = UiSchema.TaggedEnum({
  Confirmed: {},
});

export type ConfirmActionEvents = typeof ConfirmActionEvents.Type;

const ConfirmActionMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ClickedConfirm: {},
});

export const ConfirmActionProps = Schema.Struct({
  label: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.String,
  confirmLabel: Schema.optional(Schema.String),
  cancelLabel: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  variant: Schema.optional(
    Schema.Literals(["destructive", "outline", "secondary", "ghost"]),
  ),
  size: Schema.optional(Schema.Literals(["default", "sm", "xs"])),
});

/**
 * Accessible AlertDialog confirmation button for destructive operations.
 */
export const ConfirmAction = Html.component({
  name: "ConfirmAction",
  props: ConfirmActionProps,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ConfirmActionMessage,
  events: ConfirmActionEvents,
}).make({
  init: () => ({ open: false }),
  update: ($, message) =>
    ConfirmActionMessage.match(message, {
      Opened: () => $.set({ open: true }),
      Closed: () => $.set({ open: false }),
      ClickedConfirm: () =>
        $.set({ open: false }).emit(ConfirmActionEvents.Confirmed()),
    }),
  view: (h, model) =>
    AlertDialog(h, {
      key: "confirm-dialog",
      props: { open: model.open },
      onEmit: {
        RequestedOpen: () => ConfirmActionMessage.Opened(),
        RequestedClose: () => ConfirmActionMessage.Closed(),
        Settled: () => undefined,
      },
      view: (alertDialog) =>
        h.span.class("inline-flex").children(
          Button(h, {
            variant: h.props.variant ?? "destructive",
            size: h.props.size ?? "sm",
            props: { disabled: h.props.disabled === true },
            element: AlertDialogTrigger(h, alertDialog),
          }).children(h.props.label),
          AlertDialogContent(h, alertDialog).children(
            AlertDialogHeader(h).children(
              AlertDialogTitle(h, alertDialog).children(
                h.props.title ?? h.props.label,
              ),
              AlertDialogDescription(h, alertDialog).children(
                h.props.description,
              ),
            ),
            AlertDialogFooter(h).children(
              AlertDialogCancel(h, alertDialog).children(
                h.props.cancelLabel ?? "Cancel",
              ),
              AlertDialogAction(h, {
                variant: "destructive",
                onPress: ConfirmActionMessage.ClickedConfirm(),
              }).children(h.props.confirmLabel ?? h.props.label),
            ),
          ),
        ),
    }),
});
