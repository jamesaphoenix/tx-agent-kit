CREATE OR REPLACE FUNCTION member_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM organization WHERE id = OLD.organization_id FOR UPDATE;
  -- Parent-first cascading organization deletion is allowed.
  IF NOT FOUND THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = OLD.role THEN RETURN NEW; END IF;
  IF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner') AND
    NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id <> OLD.id AND role = 'owner')
    THEN RAISE EXCEPTION 'Transfer ownership before removing or demoting an owner'; END IF;
  IF OLD.role IN ('owner', 'admin') AND (TG_OP = 'DELETE' OR NEW.role NOT IN ('owner', 'admin')) AND
    NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id <> OLD.id AND role IN ('owner', 'admin'))
    THEN RAISE EXCEPTION 'The last administrator cannot be removed or demoted'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS member_role_guard ON member;
CREATE TRIGGER member_role_guard BEFORE UPDATE OF role OR DELETE ON member FOR EACH ROW EXECUTE FUNCTION member_role_guard();
CREATE UNIQUE INDEX IF NOT EXISTS organization_member_once ON member(organization_id, user_id);
