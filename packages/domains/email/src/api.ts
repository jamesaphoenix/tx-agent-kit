import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { campaigns, emailPreferences, emailSends } from "./schema";

export const EmailSendSchema = publicRecord(createSelectSchema(emailSends), {
  public: [
    "id",
    "tenantId",
    "recipient",
    "subject",
    "body",
    "status",
    "providerId",
    "createdAt",
    "sentAt",
  ],
  private: [],
});

/** `token` stays private: anyone who has it can unsubscribe the recipient. */
export const EmailPreferencePublicSchema = publicRecord(
  createSelectSchema(emailPreferences),
  {
    public: ["id", "tenantId", "recipient", "unsubscribedAt"],
    private: ["token"],
  },
);

export const CampaignStepSchema = Schema.Struct({
  delayMs: Schema.Number,
  subject: Schema.String,
  body: Schema.String,
});

export const CampaignSchema = publicRecord(
  createSelectSchema(campaigns, {
    steps: () => Schema.Array(CampaignStepSchema),
  }),
  {
    public: [
      "id",
      "tenantId",
      "name",
      "trigger",
      "steps",
      "createdAt",
      "cancelledAt",
    ],
    private: [],
  },
);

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

export const EmailSendListQuery = defineListQuery({
  name: "email.sends",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "status", "id"],
  filters: {
    status: Filter.enum(emailSends.status.enumValues),
    recipient: Filter.text(),
  },
});

export const EmailErrors = AppHttpErrors;
