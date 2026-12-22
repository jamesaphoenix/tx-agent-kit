import { Organizations } from "@tx-agent-kit/organization";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import { ID, Invite, Ok, Resource, signedIn, Tenant } from "./shared";

export const invitesOperations = {
  listInvitations: op(
    "listInvitations",
    "invites list",
    "GET",
    "/api/organizations/:tenantId/invitations",
    Tenant,
    Schema.Array(Invite),
    (c, i) =>
      inControl(
        c.env,
        Organizations.use((s) => s.listInvitations(i.tenantId)),
        Organizations.Live,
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
  revokeInvitation: op(
    "revokeInvitation",
    "invites revoke",
    "POST",
    "/api/organizations/:tenantId/invitations/:id/revoke",
    Resource,
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const row = yield* inControl(
          c.env,
          Organizations.use((s) => s.findInvitation(i.tenantId, i.id)),
          Organizations.Live,
        );
        if (!row)
          return yield* failure("not_found", "Invitation not found.");
        yield* attempt(() =>
          c.auth.api.cancelInvitation({
            headers: c.actor.headers,
            body: { invitationId: i.id },
          }),
        );
        return { ok: true };
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  acceptInvitation: op(
    "acceptInvitation",
    "invites accept",
    "POST",
    "/api/invitations/:id/accept",
    Schema.Struct({ id: ID }),
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* attempt(() =>
          c.auth.api.acceptInvitation({
            headers: c.actor.headers,
            body: { invitationId: i.id },
          }),
        );
        return { ok: true };
      })),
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
