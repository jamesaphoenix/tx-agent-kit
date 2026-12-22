import {
  CommitCredits,
  CreditAccountSchema,
  CreditBalanceSchema,
  CreditLedgerListQuery,
  LedgerEntrySchema,
  ReservationSchema,
  ReserveCredits,
  UsageRecordListQuery,
  UsageRecordSchema,
} from "@domains/credits/api";
import { Schema } from "effect";
import {
  BILLABLE_IDEMPOTENT,
  bodyContract,
  contract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
  WRITE_IDEMPOTENT,
} from "../../platform/contract";

export const getCreditAccount = contract("GET", {
  id: "getCreditAccount",
  group: "credits",
  command: "credits balance",
  path: "/api/organizations/:tenantId/credits",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: CreditBalanceSchema,
});

export const getCreditLedger = listContract({
  id: "getCreditLedger",
  group: "credits",
  command: "credits ledger",
  path: "/api/organizations/:tenantId/credits/ledger",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: CreditLedgerListQuery,
  item: LedgerEntrySchema,
});

export const getUsage = listContract({
  id: "getUsage",
  group: "credits",
  command: "credits usage",
  path: "/api/organizations/:tenantId/usage",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: UsageRecordListQuery,
  item: UsageRecordSchema,
});

export const reserveCredits = bodyContract("POST", {
  id: "reserveCredits",
  group: "credits",
  command: "credits reserve",
  path: "/api/organizations/:tenantId/credits/reservations",
  access: "admin",
  effects: WRITE_IDEMPOTENT,
  params: tenantParams,
  body: ReserveCredits,
  output: ReservationSchema,
});

export const commitCredits = bodyContract("POST", {
  id: "commitCredits",
  group: "credits",
  command: "credits commit",
  path: "/api/organizations/:tenantId/credits/reservations/:id/commit",
  access: "admin",
  effects: BILLABLE_IDEMPOTENT,
  params: resourceParams,
  body: CommitCredits,
  output: CreditAccountSchema,
});

export const releaseCredits = contract("POST", {
  id: "releaseCredits",
  group: "credits",
  command: "credits release",
  path: "/api/organizations/:tenantId/credits/reservations/:id/release",
  access: "admin",
  effects: WRITE_IDEMPOTENT,
  params: resourceParams,
  output: CreditAccountSchema,
});

export const setSpendCap = bodyContract("PATCH", {
  id: "setSpendCap",
  group: "credits",
  command: "credits cap",
  path: "/api/organizations/:tenantId/credits/cap",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({
    amount: Schema.NullOr(
      Schema.Finite.pipe(
        Schema.check(Schema.isInt()),
        Schema.check(Schema.isGreaterThan(0)),
        Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
      ),
    ),
  }),
  output: CreditAccountSchema,
});

export const creditsContracts = [
  getCreditAccount,
  getCreditLedger,
  getUsage,
  reserveCredits,
  commitCredits,
  releaseCredits,
  setSpendCap,
] as const;

export const creditsGroup = signedInGroup("credits", creditsContracts);
