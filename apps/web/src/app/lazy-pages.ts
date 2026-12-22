import { Component, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon } from "@/lib/icons";

// Lazy-loaded secondary and operational module pages to keep initial bundle lean.
export const LazyBillingPage = Component.lazy("BillingPage", () =>
  import("@/features/billing/billing-page").then((m) => m.BillingPage),
);

export const LazyCampaignsPage = Component.lazy("CampaignsPage", () =>
  import("@/features/campaigns/campaigns-page").then((m) => m.CampaignsPage),
);

export const LazyAutomationsPage = Component.lazy("AutomationsPage", () =>
  import("@/features/automations/automations-page").then((m) => m.AutomationsPage),
);

export const LazyNativeJobsPage = Component.lazy("NativeJobsPage", () =>
  import("@/features/native-jobs/native-jobs-page").then((m) => m.NativeJobsPage),
);

export const LazyAuditPage = Component.lazy("AuditPage", () =>
  import("@/features/audit/audit-page").then((m) => m.AuditPage),
);

export const LazyDataPage = Component.lazy("DataPage", () =>
  import("@/features/data-explorer/data-page").then((m) => m.DataPage),
);

export const LazyAdminPage = Component.lazy("AdminPage", () =>
  import("@/features/admin/admin-page").then((m) => m.AdminPage),
);

export const LazyAdminFeedbackPage = Component.lazy("AdminFeedbackPage", () =>
  import("@/features/admin/admin-feedback-page").then((m) => m.AdminFeedbackPage),
);

export function lazyFallback<Msg>(
  h: Html.H<Msg>,
  result: Component.Lazy.Result,
): View.Content<Msg> {
  if (result._tag === "Failure") {
    return h.div.class("p-6").children(
      Alert(h, { variant: "destructive" }).children(
        Icon(h, AlertCircleIcon),
        AlertTitle(h).children("Unable to load module"),
        AlertDescription(h).children(
          "Reload the page or choose another section from the sidebar.",
        ),
      ),
    );
  }
  return h.div.class("space-y-4 px-5 py-6 md:px-7").children(
    Skeleton(h, { class: "h-8 w-56" }),
    Skeleton(h, { class: "h-32 w-full rounded-xl" }),
    Skeleton(h, { class: "h-48 w-full rounded-xl" }),
  );
}
