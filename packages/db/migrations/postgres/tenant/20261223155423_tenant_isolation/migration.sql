DROP TRIGGER IF EXISTS ledger_guard ON credit_ledger;
DROP TRIGGER IF EXISTS ledger_balance ON credit_ledger;
DROP TRIGGER IF EXISTS reservation_cap ON credit_reservations;
DROP TRIGGER IF EXISTS usage_cap ON usage_records;
DROP TRIGGER IF EXISTS ledger_no_update ON credit_ledger;
DROP TRIGGER IF EXISTS usage_no_update ON usage_records;
DROP TRIGGER IF EXISTS reversals_no_update ON credit_reversals;
DROP TRIGGER IF EXISTS funding_guard ON budget_fundings;
DROP TRIGGER IF EXISTS funding_no_update ON budget_fundings;
DROP TRIGGER IF EXISTS metered_action_no_delete ON metered_actions;
DROP TRIGGER IF EXISTS metered_action_final ON metered_actions;
DROP TRIGGER IF EXISTS budget_policy_final ON job_budgets;
DROP TRIGGER IF EXISTS budget_request_final ON budget_requests;
DROP TRIGGER IF EXISTS budget_request_no_delete ON budget_requests;
DROP TRIGGER IF EXISTS tx_outbox_insert_notify ON domain_events;
ALTER TABLE "automation_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "budget_fundings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_reversals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "budget_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_reservations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_budgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "metered_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "usage_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feature_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feature_votes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "domain_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_enrollments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_campaigns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_sends" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "native_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "automation_runs" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "automations" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "budget_fundings" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_reversals" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "budget_requests" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_accounts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_ledger" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_reservations" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_budgets" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "metered_actions" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "usage_records" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "feature_requests" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "feature_votes" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "domain_events" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_deliveries" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notifications" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_enrollments" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_campaigns" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_preferences" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_sends" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "native_jobs" AS PERMISSIVE FOR ALL TO public USING (tenant_id = current_setting('app.tenant_id'));
-- Triggers of every domain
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
CREATE TRIGGER ledger_guard BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_guard();
CREATE OR REPLACE FUNCTION credit_ledger_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE credit_accounts SET balance = balance + NEW.amount WHERE tenant_id = NEW.tenant_id; RETURN NEW; END; $$;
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
CREATE TRIGGER reservation_cap BEFORE INSERT ON credit_reservations FOR EACH ROW EXECUTE FUNCTION credit_reservation_cap();
CREATE OR REPLACE FUNCTION credit_usage_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; held_amount bigint; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT amount INTO held_amount FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND id = NEW.reservation_id AND state = 'held';
  IF held_amount IS NOT NULL AND NEW.amount <= held_amount THEN
    RETURN NEW;
  END IF;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held' AND id <> NEW.reservation_id), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER usage_cap BEFORE INSERT ON usage_records FOR EACH ROW EXECUTE FUNCTION credit_usage_cap();
CREATE OR REPLACE FUNCTION immutable_credit_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable financial history'; END; $$;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
CREATE TRIGGER usage_no_update BEFORE UPDATE OR DELETE ON usage_records FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
CREATE TRIGGER reversals_no_update BEFORE UPDATE OR DELETE ON credit_reversals FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();

CREATE OR REPLACE FUNCTION metered_funding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM budget_fundings WHERE tenant_id=NEW.tenant_id AND reservation_id=NEW.reservation_id) THEN RETURN NULL; END IF;
 IF NEW.amount<=0 OR NOT EXISTS(SELECT 1 FROM credit_reservations WHERE tenant_id=NEW.tenant_id AND id=NEW.reservation_id AND amount=NEW.amount AND state='held') THEN RAISE EXCEPTION 'funding requires a matching credit hold'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER funding_guard BEFORE INSERT ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_funding_guard();
CREATE OR REPLACE FUNCTION metered_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable metered audit'; END; $$;
CREATE TRIGGER funding_no_update BEFORE UPDATE OR DELETE ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER metered_action_no_delete BEFORE DELETE ON metered_actions FOR EACH ROW EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER metered_action_final BEFORE UPDATE ON metered_actions FOR EACH ROW WHEN(OLD.state='recorded') EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_policy_final BEFORE UPDATE ON job_budgets FOR EACH ROW WHEN(OLD.policy IS DISTINCT FROM NEW.policy OR OLD.deadline_at IS DISTINCT FROM NEW.deadline_at) EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_request_final BEFORE UPDATE ON budget_requests FOR EACH ROW WHEN(OLD.status!='pending') EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_request_no_delete BEFORE DELETE ON budget_requests FOR EACH ROW EXECUTE FUNCTION metered_immutable();

-- Notifications are wakeups. Durable rows and per-consumer receipts are authoritative.
CREATE OR REPLACE FUNCTION tx_outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(CASE WHEN TG_TABLE_SCHEMA = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(TG_TABLE_SCHEMA) END, '');
  RETURN NULL;
END; $$;
CREATE TRIGGER tx_outbox_insert_notify AFTER INSERT ON domain_events
FOR EACH STATEMENT EXECUTE FUNCTION tx_outbox_notify();
