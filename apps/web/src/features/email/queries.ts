import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { EmailTag } from "@/lib/query-tags";

export class EmailQuery extends UiHttpApi.QueryService<EmailQuery>()(
  "email/DeliveryStatus",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "getEmailDeliveryStatus",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [EmailTag],
  },
) {}

export class EmailPreviewsQuery extends UiHttpApi.QueryService<EmailPreviewsQuery>()(
  "email/Previews",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "emailPreviews",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "15 seconds",
    tags: [EmailTag],
  },
) {}

export class EmailPreferencesQuery extends UiHttpApi.QueryService<EmailPreferencesQuery>()(
  "email/Preferences",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "emailPreferences",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [EmailTag],
  },
) {}

export class SetEmailPreferencesCommand extends UiHttpApi.CommandService<SetEmailPreferencesCommand>()(
  "email/SetPreferences",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "setEmailPreferences",
    invalidates: () => [EmailTag],
  },
) {}

export class UnsubscribeCommand extends UiHttpApi.CommandService<UnsubscribeCommand>()(
  "email/Unsubscribe",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "emailPublic",
    endpoint: "unsubscribe",
  },
) {}

export const EmailLayer = Layer.mergeAll(
  EmailQuery.layer,
  EmailPreviewsQuery.layer,
  EmailPreferencesQuery.layer,
  SetEmailPreferencesCommand.layer,
  UnsubscribeCommand.layer,
);
