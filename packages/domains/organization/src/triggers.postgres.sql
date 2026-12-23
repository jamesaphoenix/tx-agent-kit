-- An organization keeps at least one owner and one administrator. `role` can hold several roles,
-- separated by commas. Deleting the organization itself still removes every member.
CREATE OR REPLACE FUNCTION member_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  before text[] := string_to_array(replace(OLD.role, ' ', ''), ',');
  after text[] := '{}';
BEGIN
  PERFORM 1 FROM organization WHERE id = OLD.organization_id FOR UPDATE;
  IF NOT FOUND THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' THEN after := string_to_array(replace(NEW.role, ' ', ''), ','); END IF;
  IF 'owner' = ANY (before) AND 'owner' <> ALL (after) AND NOT EXISTS (
    SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id <> OLD.id
      AND string_to_array(replace(role, ' ', ''), ',') && '{owner}')
    THEN RAISE EXCEPTION 'Transfer ownership before removing or demoting an owner'; END IF;
  IF before && '{owner,admin}' AND NOT after && '{owner,admin}' AND NOT EXISTS (
    SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id <> OLD.id
      AND string_to_array(replace(role, ' ', ''), ',') && '{owner,admin}')
    THEN RAISE EXCEPTION 'The last administrator cannot be removed or demoted'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER member_role_guard BEFORE UPDATE OF role OR DELETE ON member FOR EACH ROW EXECUTE FUNCTION member_role_guard();
CREATE UNIQUE INDEX IF NOT EXISTS organization_member_once ON member(organization_id, user_id);
