import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import {
  budgetRequests,
  creditAccounts,
  creditLedger,
  creditReservations,
  jobBudgets,
  meteredActions,
  usageRecords,
} from "./schema";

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

export const CreditAccountSchema = publicRecord(
  createSelectSchema(creditAccounts),
  {
    public: ["tenantId", "balance", "frozen", "spendCap", "createdAt"],
    private: [],
  },
);

/** An account together with all credits it ever used. */
export const CreditBalanceSchema = CreditAccountSchema.pipe(
  Schema.fieldsAssign({ usedCredits: Schema.Finite }),
);

export const LedgerEntrySchema = publicRecord(
  createSelectSchema(creditLedger),
  {
    public: ["id", "tenantId", "reference", "amount", "kind", "createdAt"],
    private: [],
  },
);
export type LedgerEntryRecord = typeof LedgerEntrySchema.Type;

export const ReservationSchema = publicRecord(
  createSelectSchema(creditReservations),
  {
    public: [
      "id",
      "tenantId",
      "amount",
      "operation",
      "state",
      "expiresAt",
      "createdAt",
    ],
    private: [],
  },
);

export const UsageRecordSchema = publicRecord(
  createSelectSchema(usageRecords),
  {
    public: [
      "id",
      "tenantId",
      "reservationId",
      "operation",
      "amount",
      "createdAt",
    ],
    private: [],
  },
);

export const JobBudgetSchema = publicRecord(
  createSelectSchema(jobBudgets, { policy: () => PricingPolicySchema }),
  {
    public: [
      "tenantId",
      "jobId",
      "limitCredits",
      "spentCredits",
      "allocatedCredits",
      "revision",
      "status",
      "policy",
      "deadlineAt",
      "createdAt",
    ],
    private: [],
  },
);

export const BudgetRequestSchema = publicRecord(
  createSelectSchema(budgetRequests),
  {
    public: [
      "tenantId",
      "id",
      "jobId",
      "expectedRevision",
      "requestedBudgetCredits",
      "status",
      "approvedBudgetCredits",
      "decidedBy",
      "createdAt",
      "decidedAt",
    ],
    private: [],
  },
);

export const MeteredActionPublicSchema = publicRecord(
  createSelectSchema(meteredActions, { result: () => Schema.JsonObject }),
  {
    public: [
      "tenantId",
      "jobId",
      "actionId",
      "operation",
      "maxCredits",
      "state",
      "actualCredits",
      "reconciledBy",
      "providerReference",
      "providerCostUsd",
      "result",
      "createdAt",
      "completedAt",
    ],
    private: ["claimToken"],
  },
);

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
    kind: Filter.enum(creditLedger.kind.enumValues),
    reference: Filter.text(),
    amount: Filter.number(),
    createdAt: Filter.number(),
  },
});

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

export const CreditsErrors = AppHttpErrors;
