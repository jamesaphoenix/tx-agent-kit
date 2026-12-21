import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const EmailSendStatusSchema = Schema.Literals([
  "pending",
  "sent",
  "suppressed",
  "failed",
  "expired",
]);

export const EmailSendSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  recipient: Schema.String,
  subject: Schema.String,
  body: Schema.String,
  status: EmailSendStatusSchema,
  providerId: Schema.NullOr(Schema.String),
  createdAt: Schema.Int,
  sentAt: Schema.NullOr(Schema.Int),
});
export type EmailSendRecord = typeof EmailSendSchema.Type;

/** Public email preference schema omitting the unsubscribe bearer secret. */
export const EmailPreferencePublicSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  recipient: Schema.String,
  unsubscribedAt: Schema.NullOr(Schema.Int),
});
export type EmailPreferencePublic = typeof EmailPreferencePublicSchema.Type;

export const CampaignStepSchema = Schema.Struct({
  delayMs: Schema.Number,
  subject: Schema.String,
  body: Schema.String,
});

export const CampaignSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  name: Schema.String,
  trigger: Schema.String,
  steps: Schema.Array(CampaignStepSchema),
  createdAt: Schema.Int,
  cancelledAt: Schema.NullOr(Schema.Int),
});
export type CampaignRecord = typeof CampaignSchema.Type;

/** Transitional aliases for Wave 1 compatibility. */
export const EmailSend = EmailSendSchema;
export const Campaign = CampaignSchema;

export const EmailDeliveryStatusSchema = Schema.Struct({
  mode: Schema.Literals(["preview", "unconfigured", "enabled"]),
  message: Schema.String,
});

export const CampaignListQuery = defineListQuery({
  name: "email.campaigns",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "name", "trigger", "id"],
  filters: {
    name: Filter.text(),
    trigger: Filter.text(),
  },
});

export const CampaignPageSchema = CampaignListQuery.PageSchema(CampaignSchema);

export const EmailSendListQuery = defineListQuery({
  name: "email.sends",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "status", "id"],
  filters: {
    status: Filter.enum(["pending", "sent", "suppressed", "failed", "expired"]),
    recipient: Filter.text(),
  },
});

export const EmailSendPageSchema =
  EmailSendListQuery.PageSchema(EmailSendSchema);

export const EmailErrors = AppHttpErrors;
