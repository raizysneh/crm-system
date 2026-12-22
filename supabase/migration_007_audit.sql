-- =============================================================================
-- Migration 007: audit trail and error log
--
-- 1. audit_logs becomes the single log (the screen already reads it).
--    The older, unused table audit_log is NOT touched.
-- 2. Database triggers record every create / update / delete on customers,
--    projects, tasks, time_entries and users: who, what, before/after, when.
--    Because it happens inside the database it cannot be skipped by any screen.
-- 3. Who did it:
--      * direct calls from the browser  -> auth.uid() (the signed-in user)
--      * server routes (service key)    -> the "x-actor-id" header the server
--        sends. Only trusted for the service role, so a browser can't fake it.
-- 4. The log is read-only: only an admin can read it (RLS), and nobody —
--    not the server, not an admin — can edit or delete a row (trigger).
-- 5. If writing the log fails, the user's action still goes through.
-- 6. error_alerts: remembers when an error was last notified / emailed, so the
--    same error doesn't spam the admin.
--
-- BACKUP FIRST: Supabase Dashboard -> Database -> Backups (or Settings -> Backups).
-- Safe to run more than once. Deletes no data.
--
-- ROLLBACK (undo) — run this block:
--   DROP TRIGGER IF EXISTS audit_customers   ON public.customers;
--   DROP TRIGGER IF EXISTS audit_projects    ON public.projects;
--   DROP TRIGGER IF EXISTS audit_tasks       ON public.tasks;
--   DROP TRIGGER IF EXISTS audit_time_entries ON public.time_entries;
--   DROP TRIGGER IF EXISTS audit_users       ON public.users;
--   DROP TRIGGER IF EXISTS audit_logs_immutable ON public.audit_logs;
--   DROP FUNCTION IF EXISTS public.audit_row_change();
--   DROP FUNCTION IF EXISTS public.audit_logs_block_changes();
--   DROP FUNCTION IF EXISTS public.audit_actor_id();
--   DROP TABLE IF EXISTS public.error_alerts;
--   GRANT UPDATE, DELETE ON public.audit_logs TO authenticated, service_role;
--   DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
--   CREATE POLICY "audit_logs_admin_all" ON public.audit_logs FOR ALL TO authenticated
--     USING (public.get_user_role(auth.uid()) = 'admin')
--     WITH CHECK (public.get_user_role(auth.uid()) = 'admin');
--   (The added columns severity/source/message/fingerprint can stay; they are harmless.)
-- =============================================================================

BEGIN;

-- ── 1. Columns for error entries ─────────────────────────────────────────────
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS severity    TEXT NOT NULL DEFAULT 'info';
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS source      TEXT;   -- e.g. "api/tasks", "cron/daily", "mail"
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS message     TEXT;   -- short, already scrubbed of secrets
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS fingerprint TEXT;   -- groups repeats of the same error
DO $$ BEGIN
  ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_severity_check
    CHECK (severity IN ('info', 'warning', 'error', 'critical'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_audit_logs_severity ON public.audit_logs(severity, created_at DESC);

-- ── 2. Read-only for admins, write-only through the database/server ──────────
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "audit_logs_admin_all"  ON public.audit_logs;
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.audit_logs FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin');
-- No INSERT/UPDATE/DELETE policy: browsers can't write the log at all.
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM anon, authenticated, service_role;

-- Block edits and deletes for everyone, including the server and the SQL editor.
-- The one allowed change: when a user account is deleted, its user_id becomes
-- NULL (ON DELETE SET NULL) — the entry itself stays.
CREATE OR REPLACE FUNCTION public.audit_logs_block_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.user_id IS NULL AND OLD.user_id IS NOT NULL
     AND (to_jsonb(NEW) - 'user_id') = (to_jsonb(OLD) - 'user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit log entries cannot be changed or deleted';
END;
$$;
DROP TRIGGER IF EXISTS audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.audit_logs_block_changes();

-- ── 3. Who is acting ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.audit_actor_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_hdr   TEXT;
BEGIN
  IF v_actor IS NULL
     AND COALESCE(current_setting('request.jwt.claims', true), '') <> ''
     AND (current_setting('request.jwt.claims', true)::json ->> 'role') = 'service_role' THEN
    v_hdr := NULLIF(current_setting('request.headers', true), '')::json ->> 'x-actor-id';
    IF v_hdr ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_actor := v_hdr::uuid;
    END IF;
  END IF;
  RETURN v_actor;
EXCEPTION WHEN OTHERS THEN
  RETURN auth.uid();
END;
$$;

-- ── 4. The change-recording trigger ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old    JSONB;
  v_new    JSONB;
  v_key    TEXT;
  v_before JSONB := '{}'::jsonb;
  v_after  JSONB := '{}'::jsonb;
  v_actor  UUID;
  -- Bookkeeping columns: a change to only these is not worth a log line.
  v_noise  TEXT[] := ARRAY['updated_at', 'due_reminder_sent_at'];
BEGIN
  BEGIN
    v_actor := public.audit_actor_id();

    IF TG_OP = 'INSERT' THEN
      v_new := to_jsonb(NEW);
    ELSIF TG_OP = 'DELETE' THEN
      v_old := to_jsonb(OLD);
    ELSE
      v_old := to_jsonb(OLD);
      v_new := to_jsonb(NEW);
      -- Keep only what changed, before and after.
      FOR v_key IN SELECT jsonb_object_keys(v_new) LOOP
        IF NOT (v_key = ANY (v_noise)) AND (v_old -> v_key) IS DISTINCT FROM (v_new -> v_key) THEN
          v_before := v_before || jsonb_build_object(v_key, v_old -> v_key);
          v_after  := v_after  || jsonb_build_object(v_key, v_new -> v_key);
        END IF;
      END LOOP;
      IF v_after = '{}'::jsonb THEN
        RETURN NULL;  -- nothing meaningful changed
      END IF;
      -- Keep a label so the log stays readable after the row is gone.
      IF v_new ? 'title'        THEN v_after := v_after || jsonb_build_object('title', v_new -> 'title'); END IF;
      IF v_new ? 'name'         THEN v_after := v_after || jsonb_build_object('name', v_new -> 'name'); END IF;
      IF v_new ? 'company_name' THEN v_after := v_after || jsonb_build_object('company_name', v_new -> 'company_name'); END IF;
      IF v_new ? 'full_name'    THEN v_after := v_after || jsonb_build_object('full_name', v_new -> 'full_name'); END IF;
      v_old := v_before;
      v_new := v_after;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_value, new_value, severity, source)
    VALUES (
      v_actor,
      CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END,
      TG_ARGV[0],
      CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END,
      v_old,
      v_new,
      'info',
      'db'
    );
  EXCEPTION WHEN OTHERS THEN
    -- Never block the user's action because the log failed.
    RAISE WARNING 'audit_row_change failed on %: %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS audit_customers ON public.customers;
CREATE TRIGGER audit_customers AFTER INSERT OR UPDATE OR DELETE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('customer');

DROP TRIGGER IF EXISTS audit_projects ON public.projects;
CREATE TRIGGER audit_projects AFTER INSERT OR UPDATE OR DELETE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('project');

DROP TRIGGER IF EXISTS audit_tasks ON public.tasks;
CREATE TRIGGER audit_tasks AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('task');

DROP TRIGGER IF EXISTS audit_time_entries ON public.time_entries;
CREATE TRIGGER audit_time_entries AFTER INSERT OR UPDATE OR DELETE ON public.time_entries
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('time_entry');

DROP TRIGGER IF EXISTS audit_users ON public.users;
CREATE TRIGGER audit_users AFTER INSERT OR UPDATE OR DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('user');

-- ── 5. Alert throttling (server only) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.error_alerts (
  fingerprint      TEXT PRIMARY KEY,
  occurrences      INTEGER NOT NULL DEFAULT 0,
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_notified_at TIMESTAMPTZ,
  last_emailed_at  TIMESTAMPTZ
);
ALTER TABLE public.error_alerts ENABLE ROW LEVEL SECURITY;
-- No policies: only the server (service key) uses it.

COMMIT;
