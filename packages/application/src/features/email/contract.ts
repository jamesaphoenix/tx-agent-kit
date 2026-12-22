import {
  EmailDeliveryStatusSchema,
  EmailPreferencePublicSchema,
  EmailSendListQuery,
  EmailSendSchema,
} from "@domains/email/api";
import { Schema } from "effect";
import {
  ApiId,
  ApiOkSchema,
  bodyContract,
  contract,
  listContract,
  publicGroup,
  READ,
  signedInGroup,
  tenantParams,
  WRITE,
  WRITE_IDEMPOTENT,
} from "../../platform/contract";

export const getEmailDeliveryStatus = contract("GET", {
  id: "getEmailDeliveryStatus",
  group: "email",
  command: "email status",
  path: "/api/organizations/:tenantId/email/delivery",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: EmailDeliveryStatusSchema,
});

export const emailPreviews = listContract({
  id: "emailPreviews",
  group: "email",
  command: "email previews",
  path: "/api/organizations/:tenantId/email/previews",
  access: "admin",
  effects: READ,
  params: tenantParams,
  query: EmailSendListQuery,
  item: EmailSendSchema,
});

export const emailPreferences = contract("GET", {
  id: "emailPreferences",
  group: "email",
  command: "email preferences",
  path: "/api/organizations/:tenantId/email/preferences",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(EmailPreferencePublicSchema),
});

export const setEmailPreferences = bodyContract("PATCH", {
  id: "setEmailPreferences",
  group: "email",
  command: "email subscribe",
  path: "/api/organizations/:tenantId/email/preferences",
  access: "member",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({ subscribed: Schema.Boolean }),
  output: ApiOkSchema,
});

export const unsubscribe = contract("POST", {
  id: "unsubscribe",
  group: "emailPublic",
  command: "email unsubscribe",
  path: "/api/unsubscribe/:tenantId/:token",
  access: "public",
  effects: WRITE_IDEMPOTENT,
  protocol: "unsubscribe",
  params: { tenantId: ApiId, token: ApiId },
  output: ApiOkSchema,
});

export const emailContracts = [
  getEmailDeliveryStatus,
  emailPreviews,
  emailPreferences,
  setEmailPreferences,
] as const;
export const emailGroup = signedInGroup("email", emailContracts);

export const emailPublicContracts = [unsubscribe] as const;
export const emailPublicGroup = publicGroup("emailPublic", emailPublicContracts);
