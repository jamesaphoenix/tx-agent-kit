
CREATE TABLE "budget_fundings" (
	"tenant_id" text,
	"reservation_id" text,
	"job_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "budget_fundings_pkey" PRIMARY KEY("tenant_id","reservation_id")
);
--> statement-breakpoint
CREATE TABLE "budget_requests" (
	"tenant_id" text,
	"id" text,
	"job_id" text NOT NULL,
	"expected_revision" bigint NOT NULL,
	"requested_budget_credits" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approved_budget_credits" bigint,
	"decided_by" text,
	"created_at" bigint NOT NULL,
	"decided_at" bigint,
	CONSTRAINT "budget_requests_pkey" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "job_budgets" (
	"tenant_id" text,
	"job_id" text,
	"limit_credits" bigint NOT NULL,
	"spent_credits" bigint DEFAULT 0 NOT NULL,
	"allocated_credits" bigint DEFAULT 0 NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"policy" jsonb NOT NULL,
	"deadline_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "job_budgets_pkey" PRIMARY KEY("tenant_id","job_id"),
	CONSTRAINT "budget_bounds" CHECK ("limit_credits" > 0 AND "spent_credits" >= 0 AND "allocated_credits" >= 0 AND "spent_credits" + "allocated_credits" <= "limit_credits")
);
--> statement-breakpoint
CREATE TABLE "metered_actions" (
	"tenant_id" text,
	"job_id" text,
	"action_id" text,
	"operation" text NOT NULL,
	"max_credits" bigint NOT NULL,
	"state" text NOT NULL,
	"claim_token" text NOT NULL,
	"actual_credits" bigint,
	"reconciled_by" text,
	"provider_reference" text,
	"provider_cost_usd" text,
	"result" jsonb,
	"created_at" bigint NOT NULL,
	"completed_at" bigint,
	CONSTRAINT "metered_actions_pkey" PRIMARY KEY("tenant_id","job_id","action_id"),
	CONSTRAINT "action_bounds" CHECK ("max_credits" > 0 AND ("actual_credits" IS NULL OR ("actual_credits" >= 0 AND "actual_credits" <= "max_credits")))
);
--> statement-breakpoint
ALTER TABLE "native_jobs" ADD COLUMN "billing_mode" text DEFAULT 'fixed' NOT NULL;--> statement-breakpoint
ALTER TABLE "native_jobs" ADD COLUMN "pricing_policy_id" text;--> statement-breakpoint
ALTER TABLE "native_jobs" ADD COLUMN "checkpoint" jsonb;--> statement-breakpoint
ALTER TABLE "domain_events" ADD COLUMN "trace_context" jsonb;--> statement-breakpoint
CREATE INDEX "funding_job_idx" ON "budget_fundings" ("tenant_id","job_id");--> statement-breakpoint
CREATE INDEX "budget_request_job_idx" ON "budget_requests" ("tenant_id","job_id","created_at");
-- Lock each tenant account before checking financial limits. Transactions use SERIALIZABLE.
CREATE OR REPLACE FUNCTION credit_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM credit_ledger WHERE tenant_id = NEW.tenant_id AND reference = NEW.reference) THEN RETURN NULL; END IF;
  IF NEW.amount < 0 AND NEW.kind <> 'refund' AND account.frozen THEN RAISE EXCEPTION 'account frozen'; END IF;
  IF account.balance + NEW.amount < 0 THEN RAISE EXCEPTION 'insufficient credits'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS ledger_guard ON credit_ledger;
CREATE TRIGGER ledger_guard BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_guard();
CREATE OR REPLACE FUNCTION credit_ledger_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE credit_accounts SET balance = balance + NEW.amount WHERE tenant_id = NEW.tenant_id; RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS ledger_balance ON credit_ledger;
CREATE TRIGGER ledger_balance AFTER INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_balance();
CREATE OR REPLACE FUNCTION credit_reservation_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM credit_reservations WHERE id = NEW.id AND tenant_id = NEW.tenant_id) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM credit_ledger WHERE tenant_id = NEW.tenant_id AND reference = 'reserve:' || NEW.id AND amount = -NEW.amount) THEN RAISE EXCEPTION 'reservation requires ledger debit'; END IF;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held'), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS reservation_cap ON credit_reservations;
CREATE TRIGGER reservation_cap BEFORE INSERT ON credit_reservations FOR EACH ROW EXECUTE FUNCTION credit_reservation_cap();
CREATE OR REPLACE FUNCTION credit_usage_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held' AND id <> NEW.reservation_id), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS usage_cap ON usage_records;
CREATE TRIGGER usage_cap BEFORE INSERT ON usage_records FOR EACH ROW EXECUTE FUNCTION credit_usage_cap();
CREATE OR REPLACE FUNCTION immutable_credit_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable financial history'; END; $$;
DROP TRIGGER IF EXISTS ledger_no_update ON credit_ledger;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
DROP TRIGGER IF EXISTS usage_no_update ON usage_records;
CREATE TRIGGER usage_no_update BEFORE UPDATE OR DELETE ON usage_records FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
DROP TRIGGER IF EXISTS reversals_no_update ON credit_reversals;
CREATE TRIGGER reversals_no_update BEFORE UPDATE OR DELETE ON credit_reversals FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();

CREATE OR REPLACE FUNCTION metered_funding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM budget_fundings WHERE tenant_id=NEW.tenant_id AND reservation_id=NEW.reservation_id) THEN RETURN NULL; END IF;
 IF NEW.amount<=0 OR NOT EXISTS(SELECT 1 FROM credit_reservations WHERE tenant_id=NEW.tenant_id AND id=NEW.reservation_id AND amount=NEW.amount AND state='held') THEN RAISE EXCEPTION 'funding requires a matching credit hold'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS funding_guard ON budget_fundings;
CREATE TRIGGER funding_guard BEFORE INSERT ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_funding_guard();
CREATE OR REPLACE FUNCTION metered_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable metered audit'; END; $$;
DROP TRIGGER IF EXISTS funding_no_update ON budget_fundings;
CREATE TRIGGER funding_no_update BEFORE UPDATE OR DELETE ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_immutable();
DROP TRIGGER IF EXISTS metered_action_no_delete ON metered_actions;
CREATE TRIGGER metered_action_no_delete BEFORE DELETE ON metered_actions FOR EACH ROW EXECUTE FUNCTION metered_immutable();
DROP TRIGGER IF EXISTS metered_action_final ON metered_actions;
CREATE TRIGGER metered_action_final BEFORE UPDATE ON metered_actions FOR EACH ROW WHEN(OLD.state='recorded') EXECUTE FUNCTION metered_immutable();
DROP TRIGGER IF EXISTS budget_policy_final ON job_budgets;
CREATE TRIGGER budget_policy_final BEFORE UPDATE ON job_budgets FOR EACH ROW WHEN(OLD.policy IS DISTINCT FROM NEW.policy OR OLD.deadline_at IS DISTINCT FROM NEW.deadline_at) EXECUTE FUNCTION metered_immutable();
DROP TRIGGER IF EXISTS budget_request_final ON budget_requests;
CREATE TRIGGER budget_request_final BEFORE UPDATE ON budget_requests FOR EACH ROW WHEN(OLD.status!='pending') EXECUTE FUNCTION metered_immutable();
DROP TRIGGER IF EXISTS budget_request_no_delete ON budget_requests;
CREATE TRIGGER budget_request_no_delete BEFORE DELETE ON budget_requests FOR EACH ROW EXECUTE FUNCTION metered_immutable();

-- Notifications are wakeups. Durable rows and per-consumer receipts are authoritative.
CREATE OR REPLACE FUNCTION tx_outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('outbox_new_event', '');
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS tx_outbox_insert_notify ON domain_events;
CREATE TRIGGER tx_outbox_insert_notify AFTER INSERT ON domain_events
FOR EACH STATEMENT EXECUTE FUNCTION tx_outbox_notify();
