import { Email } from "@tx-agent-kit/email";
import { Effect, Schema } from "effect";
import { inTenant } from "../context";
import { op } from "../operation";
import { ID, Ok } from "./shared";
export const emailPublicOperations = {
  unsubscribe: op(
    "unsubscribe",
    "email unsubscribe",
    "POST",
    "/api/unsubscribe/:tenantId/:token",
    Schema.Struct({ tenantId: ID, token: ID }),
    Ok,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Email.use((s) => s.unsubscribe(i.token).pipe(Effect.as({ ok: true }))),
        Email.Live,
      ),
    {
      protocol: "unsubscribe",
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "emailPublic",
    },
  ),
};
