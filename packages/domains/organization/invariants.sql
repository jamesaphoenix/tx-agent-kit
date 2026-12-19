CREATE TRIGGER member_last_admin_delete BEFORE DELETE ON member
WHEN EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id)
AND OLD.role IN ('owner','admin')
AND NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id != OLD.id AND role IN ('owner','admin'))
BEGIN SELECT RAISE(ABORT, 'The last administrator cannot be removed'); END;
CREATE TRIGGER member_last_admin_update BEFORE UPDATE OF role ON member
WHEN OLD.role IN ('owner','admin') AND NEW.role NOT IN ('owner','admin')
AND NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id != OLD.id AND role IN ('owner','admin'))
BEGIN SELECT RAISE(ABORT, 'The last administrator cannot be demoted'); END;
CREATE TRIGGER member_owner_delete BEFORE DELETE ON member
WHEN EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id)
AND OLD.role = 'owner'
AND NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id != OLD.id AND role = 'owner')
BEGIN SELECT RAISE(ABORT, 'Transfer ownership before removing an owner'); END;
CREATE TRIGGER member_owner_update BEFORE UPDATE OF role ON member
WHEN OLD.role = 'owner' AND NEW.role != 'owner'
AND NOT EXISTS (SELECT 1 FROM member WHERE organization_id = OLD.organization_id AND id != OLD.id AND role = 'owner')
BEGIN SELECT RAISE(ABORT, 'Transfer ownership before demoting an owner'); END;
CREATE UNIQUE INDEX IF NOT EXISTS organization_member_once ON member(organization_id, user_id);
