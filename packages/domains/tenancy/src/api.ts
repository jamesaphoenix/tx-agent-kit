import { Schema } from "effect";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const TenantLocationStateSchema = Schema.Literals([
  "active",
  "moving",
  "disabled",
]);
export type TenantLocationState = typeof TenantLocationStateSchema.Type;

export const TenantPlacementSchema = Schema.Struct({
  tenantId: Schema.String,
  databaseId: Schema.String,
});
export type TenantPlacement = typeof TenantPlacementSchema.Type;

export const TenancyErrors = AppHttpErrors;
