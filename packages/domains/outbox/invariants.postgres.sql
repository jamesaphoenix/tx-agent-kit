-- Notifications are wakeups. Durable rows and per-consumer receipts are authoritative.
CREATE OR REPLACE FUNCTION tx_outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(CASE WHEN TG_TABLE_SCHEMA = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(TG_TABLE_SCHEMA) END, '');
  RETURN NULL;
END; $$;
DROP TRIGGER IF EXISTS tx_outbox_insert_notify ON domain_events;
CREATE TRIGGER tx_outbox_insert_notify AFTER INSERT ON domain_events
FOR EACH STATEMENT EXECUTE FUNCTION tx_outbox_notify();
