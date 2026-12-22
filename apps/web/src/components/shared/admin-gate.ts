import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Icon } from "@/lib/icon";
import { ShieldAlertIcon } from "@/lib/icons";

export function AdminGate<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly allowed: boolean;
    readonly message?: string | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  if (!options.allowed) {
    return Alert(h).children(
      Icon(h, ShieldAlertIcon),
      AlertTitle(h).children("Administrator access required"),
      AlertDescription(h).children(
        options.message ??
          "Ask an organization administrator to manage this section.",
      ),
    );
  }
  return h.div.class("space-y-6").children(...children);
}
