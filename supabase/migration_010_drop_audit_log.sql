-- ============================================================================
-- Migration 010: remove the old, unused table audit_log
-- ----------------------------------------------------------------------------
-- Approved by the owner on 2026-12-23.
-- BACK UP THE DATABASE BEFORE RUNNING (Supabase → Database → Backups).
--
-- The system's audit log is audit_logs (with an "s"). The older table audit_log
-- was never used by the code and is empty. For safety this file refuses to drop
-- it if it holds any rows.
--
-- ROLLBACK (recreate the empty table as it was):
--   CREATE TABLE IF NOT EXISTS public.audit_log (
--     id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
--     user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
--     action text NOT NULL,
--     entity_type text NOT NULL,
--     entity_id uuid,
--     old_value jsonb,
--     new_value jsonb,
--     ip_address text,
--     created_at timestamptz DEFAULT now()
--   );
--   ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
--   CREATE POLICY "Audit log admin" ON public.audit_log FOR ALL TO authenticated
--     USING (get_user_role(auth.uid()) = 'admin');
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NULL THEN
    RAISE NOTICE 'audit_log does not exist, nothing to do';
  ELSIF EXISTS (SELECT 1 FROM public.audit_log) THEN
    RAISE EXCEPTION 'audit_log is not empty: not dropping it';
  ELSE
    DROP TABLE public.audit_log;
  END IF;
END $$;

COMMIT;
