import { AuthDirectory } from "@tx-agent-kit/auth";
import { Email, emailDeliveryStatus } from "@tx-agent-kit/email";
import {
  EmailDeliveryStatusSchema,
  EmailPreferencePublicSchema,
  EmailSendListQuery,
  EmailSendSchema,
} from "@tx-agent-kit/email/api";
import { required } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl, inTenant } from "../context";
import { op } from "../operation";
import {
  ID,
  Ok,
  signedIn,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";

export const emailOperations = {
  getEmailDeliveryStatus: op(
    "getEmailDeliveryStatus",
    "email status",
    "GET",
    "/api/organizations/:tenantId/email/delivery",
    Tenant,
    EmailDeliveryStatusSchema,
    (c) => Effect.succeed(emailDeliveryStatus(c.env)),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
  emailPreviews: op(
    "emailPreviews",
    "email previews",
    "GET",
    "/api/organizations/:tenantId/email/previews",
    TenantList,
    Schema.Array(EmailSendSchema),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Email.use((s) =>
          toListQueryInput(i, EmailSendListQuery).pipe(
            Effect.flatMap((query) => s.previewsPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Email.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
  emailPreferences: op(
    "emailPreferences",
    "email preferences",
    "GET",
    "/api/organizations/:tenantId/email/preferences",
    Tenant,
    Schema.Array(EmailPreferencePublicSchema),
    signedIn((c, i) =>
      Effect.gen(function* () {
        const email = yield* inControl(
          c.env,
          AuthDirectory.use((s) => s.findUserEmail(c.actor.userId)),
          AuthDirectory.Live,
        );
        const currentEmail = yield* required(email, "User not found.");
        return yield* inTenant(
          c.env,
          i.tenantId,
          Email.use((s) => s.preferences(currentEmail)),
          Email.Live,
        );
      }),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  setEmailPreferences: op(
    "setEmailPreferences",
    "email subscribe",
    "PATCH",
    "/api/organizations/:tenantId/email/preferences",
    Schema.Struct({ tenantId: ID, subscribed: Schema.Boolean }),
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const email = yield* inControl(
          c.env,
          AuthDirectory.use((s) => s.findUserEmail(c.actor.userId)),
          AuthDirectory.Live,
        );
        const currentEmail = yield* required(email, "User not found.");
        return yield* inTenant(
          c.env,
          i.tenantId,
          Email.use((s) => s.setPreference(currentEmail, i.subscribed)),
          Email.Live,
        );
      }),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
    },
  ),
};
