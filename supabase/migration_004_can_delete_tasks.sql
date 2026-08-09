-- Per-employee permission: can this employee delete a task directly, or must
-- they send a deletion request for admin approval (the existing default)?
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_delete_tasks BOOLEAN DEFAULT FALSE;
