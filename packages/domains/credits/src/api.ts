import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

const Amount = Schema.Finite.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isGreaterThan(0)),
  Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
);

export const PricingPolicySchema = Schema.Struct({
  id: Schema.String,
  creditsPerUsd: Schema.String,
  markupBasisPoints: Schema.Int,
});

export const CreditLedgerKindSchema = Schema.Literals([
  "grant",
  "reserve",
  "settle",
  "release",
  "refund",
]);

export const CreditReservationStateSchema = Schema.Literals([
  "held",
  "committed",
  "released",
]);

export const JobBudgetStatusSchema = Schema.Literals([
  "active",
  "awaiting_approval",
  "reconciliation",
  "closed",
]);

export const BudgetRequestStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "rejected",
]);

export const CreditAccountSchema = Schema.Struct({
  tenantId: Schema.String,
  balance: Schema.Int,
  frozen: Schema.Boolean,
  spendCap: Schema.NullOr(Schema.Int),
  createdAt: Schema.Int,
});
export type CreditAccountRecord = typeof CreditAccountSchema.Type;

export const LedgerEntrySchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  reference: Schema.String,
  amount: Schema.Int,
  kind: CreditLedgerKindSchema,
  createdAt: Schema.Int,
});
export type LedgerEntryRecord = typeof LedgerEntrySchema.Type;

export const ReservationSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  amount: Schema.Int,
  operation: Schema.String,
  state: CreditReservationStateSchema,
  expiresAt: Schema.Int,
  createdAt: Schema.Int,
});
export type ReservationRecord = typeof ReservationSchema.Type;

export const UsageRecordSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  reservationId: Schema.String,
  operation: Schema.String,
  amount: Schema.Int,
  createdAt: Schema.Int,
});
export type UsageRecordItem = typeof UsageRecordSchema.Type;

export const JobBudgetSchema = Schema.Struct({
  tenantId: Schema.String,
  jobId: Schema.String,
  limitCredits: Schema.Int,
  spentCredits: Schema.Int,
  allocatedCredits: Schema.Int,
  revision: Schema.Int,
  status: JobBudgetStatusSchema,
  policy: PricingPolicySchema,
  deadlineAt: Schema.Int,
  createdAt: Schema.Int,
});
export type JobBudgetRecord = typeof JobBudgetSchema.Type;

export const BudgetRequestSchema = Schema.Struct({
  tenantId: Schema.String,
  id: Schema.String,
  jobId: Schema.String,
  expectedRevision: Schema.Int,
  requestedBudgetCredits: Schema.Int,
  status: BudgetRequestStatusSchema,
  approvedBudgetCredits: Schema.NullOr(Schema.Int),
  decidedBy: Schema.NullOr(Schema.String),
  createdAt: Schema.Int,
  decidedAt: Schema.NullOr(Schema.Int),
});
export type BudgetRequestRecord = typeof BudgetRequestSchema.Type;

/** Public metered action schema omitting internal execution claimToken. */
export const MeteredActionPublicSchema = Schema.Struct({
  tenantId: Schema.String,
  jobId: Schema.String,
  actionId: Schema.String,
  operation: Schema.String,
  maxCredits: Schema.Int,
  state: Schema.String,
  actualCredits: Schema.NullOr(Schema.Int),
  reconciledBy: Schema.NullOr(Schema.String),
  providerReference: Schema.NullOr(Schema.String),
  providerCostUsd: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.JsonObject),
  createdAt: Schema.Int,
  completedAt: Schema.NullOr(Schema.Int),
});
export type MeteredActionPublic = typeof MeteredActionPublicSchema.Type;

/** Transitional aliases for Wave 1 compatibility. */
export const CreditAccount = CreditAccountSchema;
export const LedgerEntry = LedgerEntrySchema;
export const Reservation = ReservationSchema;
export const UsageRecord = UsageRecordSchema;

export const ReserveCredits = Schema.Struct({
  id: Schema.String,
  amount: Amount,
  operation: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(100)),
  ),
});

export const positiveAmount = Schema.decodeUnknownSync(Amount);

export const CommitCredits = Schema.Struct({
  amount: Schema.Finite.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThanOrEqualTo(0)),
    Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  ),
});

export const CreditLedgerListQuery = defineListQuery({
  name: "credits.ledger",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "amount", "kind", "id"],
  filters: {
    kind: Filter.enum(["grant", "reserve", "settle", "release", "refund"]),
    reference: Filter.text(),
    amount: Filter.number(),
    createdAt: Filter.number(),
  },
});

export const CreditLedgerPageSchema =
  CreditLedgerListQuery.PageSchema(LedgerEntrySchema);

export const UsageRecordListQuery = defineListQuery({
  name: "credits.usage",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "amount", "operation", "id"],
  filters: {
    operation: Filter.text(),
    amount: Filter.number(),
    createdAt: Filter.number(),
  },
});

export const UsageRecordPageSchema =
  UsageRecordListQuery.PageSchema(UsageRecordSchema);

export const CreditsErrors = AppHttpErrors;
