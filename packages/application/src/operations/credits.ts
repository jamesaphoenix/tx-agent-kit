import {
  CommitCredits,
  CreditAccount,
  CreditLedgerListQuery,
  Credits,
  LedgerEntry,
  Reservation,
  ReserveCredits,
  UsageRecord,
  UsageRecordListQuery,
} from "@tx-agent-kit/credits";
import { NativeJobs } from "@tx-agent-kit/native-jobs";
import { failure } from "@tx-agent-kit/runtime";
import { Effect, Layer, Schema } from "effect";
import { withTenantLayer } from "../context";
import { op } from "../operation";
import {
  credit,
  ID,
  Resource,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";

const CreditSettlementServices = Layer.mergeAll(Credits.Live, NativeJobs.Live);

const rejectNativeReservation = (id: string) =>
  Effect.gen(function* () {
    const nativeJobs = yield* NativeJobs;
    const isNativeJob = yield* nativeJobs.get(id).pipe(
      Effect.as(true),
      Effect.catchTag("DomainError", (error) =>
        error.code === "not_found" ? Effect.succeed(false) : Effect.fail(error),
      ),
    );
    if (isNativeJob) {
      return yield* failure(
        "forbidden",
        "Native job credit reservations are managed by the system",
      );
    }
  });

export const creditsOperations = {
  getCreditAccount: op(
    "getCreditAccount",
    "credits balance",
    "GET",
    "/api/organizations/:tenantId/credits",
    Tenant,
    CreditAccount,
    (c, i) => credit(c, i, (s) => s.account()),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "credits",
    },
  ),
  getCreditLedger: op(
    "getCreditLedger",
    "credits ledger",
    "GET",
    "/api/organizations/:tenantId/credits/ledger",
    TenantList,
    Schema.Array(LedgerEntry),
    (c, i) =>
      credit(c, i, (s) =>
        toListQueryInput(i, CreditLedgerListQuery).pipe(
          Effect.flatMap((query) => s.ledgerPage(query)),
          Effect.map((page) => [...page.items]),
        ),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "credits",
    },
  ),
  getUsage: op(
    "getUsage",
    "credits usage",
    "GET",
    "/api/organizations/:tenantId/usage",
    TenantList,
    Schema.Array(UsageRecord),
    (c, i) =>
      credit(c, i, (s) =>
        toListQueryInput(i, UsageRecordListQuery).pipe(
          Effect.flatMap((query) => s.usagePage(query)),
          Effect.map((page) => [...page.items]),
        ),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "credits",
    },
  ),
  reserveCredits: op(
    "reserveCredits",
    "credits reserve",
    "POST",
    "/api/organizations/:tenantId/credits/reservations",
    Tenant.pipe(Schema.fieldsAssign(ReserveCredits.fields)),
    Reservation,
    (c, i) => credit(c, i, (s) => s.reserve(i.id, i.amount, i.operation)),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "credits",
    },
  ),
  commitCredits: op(
    "commitCredits",
    "credits commit",
    "POST",
    "/api/organizations/:tenantId/credits/reservations/:id/commit",
    Resource.pipe(Schema.fieldsAssign(CommitCredits.fields)),
    CreditAccount,
    (c, i) =>
      withTenantLayer(c.env, i.tenantId, CreditSettlementServices, () =>
        Effect.gen(function* () {
          yield* rejectNativeReservation(i.id);
          const credits = yield* Credits;
          return yield* credits.commit(i.id, i.amount);
        }),
      ),
    {
      effects: {
        readOnly: false,
        billable: true,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "credits",
    },
  ),
  releaseCredits: op(
    "releaseCredits",
    "credits release",
    "POST",
    "/api/organizations/:tenantId/credits/reservations/:id/release",
    Resource,
    CreditAccount,
    (c, i) =>
      withTenantLayer(c.env, i.tenantId, CreditSettlementServices, () =>
        Effect.gen(function* () {
          yield* rejectNativeReservation(i.id);
          const credits = yield* Credits;
          return yield* credits.release(i.id);
        }),
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "credits",
    },
  ),
  setSpendCap: op(
    "setSpendCap",
    "credits cap",
    "PATCH",
    "/api/organizations/:tenantId/credits/cap",
    Schema.Struct({
      tenantId: ID,
      amount: Schema.NullOr(
        Schema.Finite.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isGreaterThan(0)),
          Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
        ),
      ),
    }),
    CreditAccount,
    (c, i) =>
      credit(c, i, (s) =>
        s.setSpendCap(i.amount).pipe(Effect.andThen(s.account())),
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "credits",
    },
  ),
};
