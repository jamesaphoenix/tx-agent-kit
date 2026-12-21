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
  actor,
  boot,
  ID,
  ListParams,
  Name,
  Ok,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";

export const organizationsOperations = [
  op(
    "listOrganizations",
    "org list",
    "GET",
    "/api/organizations",
    ListParams,
    Schema.Array(OrganizationSummary),
    (c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          s
            .listPage(
              actor(c).userId,
              toListQueryInput(i, OrganizationListQuery),
            )
            .pipe(Effect.map((page) => [...page.items])),
        ),
        Organizations.Live,
      ),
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
  op(
    "createOrganization",
    "org create",
    "POST",
    "/api/organizations",
    Schema.Struct({ name: Name, slug: Name }),
    Schema.Struct({ id: ID, name: Name }),
    (c, i) =>
      Effect.gen(function* () {
        const org = yield* attempt(() =>
          c.auth.api.createOrganization({
            headers: actor(c).headers,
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
      }),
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
  op(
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
  op(
    "updateOrganization",
    "org update",
    "PATCH",
    "/api/organizations/:tenantId",
    Schema.Struct({ tenantId: ID, name: Name }),
    Schema.Struct({ id: ID, name: Name }),
    (c, i) =>
      Effect.gen(function* () {
        const updated = yield* attempt(() =>
          c.auth.api.updateOrganization({
            headers: actor(c).headers,
            body: { organizationId: i.tenantId, data: { name: i.name } },
          }),
        );
        if (!updated)
          return yield* failure("not_found", "Organization not found.");
        return updated;
      }),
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
  op(
    "deleteOrganization",
    "org delete",
    "DELETE",
    "/api/organizations/:tenantId",
    Tenant,
    Ok,
    (c, i) =>
      Effect.gen(function* () {
        const { membership, subscription } = yield* inControl(
          c.env,
          Effect.gen(function* () {
            const organizations = yield* Organizations;
            const billing = yield* Billing;
            const membership = yield* organizations.authorize(
              actor(c).userId,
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
            headers: actor(c).headers,
            body: { organizationId: i.tenantId },
          }),
        );
        return { ok: true };
      }),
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
  op(
    "transferOwnership",
    "org transfer",
    "POST",
    "/api/organizations/:tenantId/transfer",
    Schema.Struct({ tenantId: ID, id: ID }),
    Ok,
    (c, i) =>
      inControl(
        c.env,
        Organizations.use((s) =>
          s.transferOwnership(actor(c).userId, i.tenantId, i.id),
        ),
        Organizations.Live,
      ),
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
  op(
    "listNotifications",
    "notifications list",
    "GET",
    "/api/organizations/:tenantId/notifications",
    TenantList,
    Schema.Array(Notification),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Effect.flatMap(Audit, (s) =>
          s
            .notificationsPage(
              actor(c).userId,
              toListQueryInput(i, NotificationListQuery),
            )
            .pipe(Effect.map((page) => [...page.items])),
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
      group: "organizations",
    },
  ),
  op(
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
          s
            .auditLogPage(toListQueryInput(i, AuditLogListQuery))
            .pipe(Effect.map((page) => [...page.items])),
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
];
