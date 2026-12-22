import {
  Audit,
  AuditLogListQuery,
  AuditLogSchema,
  Notification,
  NotificationListQuery,
} from "@tx-agent-kit/audit";
import { Billing } from "@tx-agent-kit/billing";
import { CreditAccount } from "@tx-agent-kit/credits";
import {
  OrganizationListQuery,
  Organizations,
  OrganizationSummary,
} from "@tx-agent-kit/organization";
import { eventRow, Outbox } from "@tx-agent-kit/outbox";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Layer, Schema } from "effect";
import { inControl, inTenant } from "../context";
import { billingLayer } from "../layers";
import { op } from "../operation";
import {
  boot,
  ID,
  ListParams,
  Name,
  Ok,
  signedIn,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";

export const organizationsOperations = {
  listOrganizations: op(
    "listOrganizations",
    "org list",
    "GET",
    "/api/organizations",
    ListParams,
    Schema.Array(OrganizationSummary),
    signedIn((c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          toListQueryInput(i, OrganizationListQuery).pipe(
            Effect.flatMap((query) => s.listPage(c.actor.userId, query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Organizations.Live,
      )),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "organizations",
    },
  ),
  createOrganization: op(
    "createOrganization",
    "org create",
    "POST",
    "/api/organizations",
    Schema.Struct({ name: Name, slug: Name }),
    Schema.Struct({ id: ID, name: Name }),
    signedIn((c, i) =>
      Effect.gen(function* () {
        const org = yield* attempt(() =>
          c.auth.api.createOrganization({
            headers: c.actor.headers,
            body: { name: i.name, slug: i.slug },
          }),
        );
        if (!org)
          return yield* failure("unavailable", "Organization creation failed.");
        yield* boot(c, org.id);
        const event = yield* eventRow(
          org.id,
          "organization.created",
          {},
          `${org.id}:organization.created`,
        );
        yield* inTenant(
          c.env,
          org.id,
          Outbox.use((s) => s.recordEvent(event)),
          Outbox.Live,
        );
        return org;
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "organizations",
    },
  ),
  bootstrapOrganization: op(
    "bootstrapOrganization",
    "org bootstrap",
    "POST",
    "/api/organizations/:tenantId/bootstrap",
    Tenant,
    CreditAccount,
    (c, i) => boot(c, i.tenantId),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "organizations",
    },
  ),
  updateOrganization: op(
    "updateOrganization",
    "org update",
    "PATCH",
    "/api/organizations/:tenantId",
    Schema.Struct({ tenantId: ID, name: Name }),
    Schema.Struct({ id: ID, name: Name }),
    signedIn((c, i) =>
      Effect.gen(function* () {
        const updated = yield* attempt(() =>
          c.auth.api.updateOrganization({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId, data: { name: i.name } },
          }),
        );
        if (!updated)
          return yield* failure("not_found", "Organization not found.");
        return updated;
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "organizations",
    },
  ),
  deleteOrganization: op(
    "deleteOrganization",
    "org delete",
    "DELETE",
    "/api/organizations/:tenantId",
    Tenant,
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const { membership, subscription } = yield* inControl(
          c.env,
          Effect.gen(function* () {
            const organizations = yield* Organizations;
            const billing = yield* Billing;
            const membership = yield* organizations.authorize(
              c.actor.userId,
              i.tenantId,
            );
            const [subscription] = yield* billing.subscription(i.tenantId);
            return { membership, subscription };
          }),
          Layer.mergeAll(Organizations.Live, billingLayer(c.env)),
        );
        if (!membership.role.split(",").includes("owner"))
          return yield* failure("forbidden", "Only an owner can delete an organization.");
        if (
          subscription?.stripeSubscriptionId &&
          subscription.status !== "canceled"
        )
          return yield* failure(
              "conflict",
              "Cancel the subscription before deleting the organization.",
            );
        yield* attempt(() =>
          c.auth.api.deleteOrganization({
            headers: c.actor.headers,
            body: { organizationId: i.tenantId },
          }),
        );
        return { ok: true };
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      access: "owner",
      admin: true,
      group: "organizations",
    },
  ),
  transferOwnership: op(
    "transferOwnership",
    "org transfer",
    "POST",
    "/api/organizations/:tenantId/transfer",
    Schema.Struct({ tenantId: ID, id: ID }),
    Ok,
    signedIn((c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          s.transferOwnership(c.actor.userId, i.tenantId, i.id),
        ),
        Organizations.Live,
      )),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      access: "owner",
      admin: true,
      group: "organizations",
    },
  ),
  listNotifications: op(
    "listNotifications",
    "notifications list",
    "GET",
    "/api/organizations/:tenantId/notifications",
    TenantList,
    Schema.Array(Notification),
    signedIn((c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Effect.flatMap(Audit, (s) =>
          toListQueryInput(i, NotificationListQuery).pipe(
            Effect.flatMap((query) => s.notificationsPage(c.actor.userId, query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Audit.Live,
      )),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "organizations",
    },
  ),
  listAuditLog: op(
    "listAuditLog",
    "audit list",
    "GET",
    "/api/organizations/:tenantId/audit",
    TenantList,
    Schema.Array(AuditLogSchema),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Effect.flatMap(Audit, (s) =>
          toListQueryInput(i, AuditLogListQuery).pipe(
            Effect.flatMap((query) => s.auditLogPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Audit.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "organizations",
    },
  ),
};
