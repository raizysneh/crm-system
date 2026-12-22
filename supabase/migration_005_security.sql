-- =============================================================================
-- migration_005_security.sql — security hardening (run once in the Supabase SQL Editor)
--
-- 1. Creates the two tables the app already uses but that were never created:
--    audit_logs (the audit log) and task_attachments (task file attachments).
-- 2. Closes direct database access for CLIENT accounts (customer portal users).
--    Until now many tables allowed ANY signed-in user, including clients, to read
--    and even change everything (all chats, all documents, all users' details,
--    every customer). The portal only talks to the server's /api routes, which
--    use the service key and do their own checks, so clients lose nothing.
--    Staff (admin / employee) keep exactly the access they had before.
-- 3. Pins the search_path of the SECURITY DEFINER role function.
--
-- Safe to run more than once.
-- =============================================================================

BEGIN;

-- ── Helpers ──────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_user_role(user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.users WHERE id = user_id;
$$;

-- True for admin and employee accounts (not clients, not anonymous).
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'employee'), FALSE);
$$;

-- Drops every existing policy on a table, so no old "allow everyone" rule survives.
CREATE OR REPLACE FUNCTION pg_temp.drop_all_policies(tbl TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE p RECORD;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, tbl);
  END LOOP;
END;
$$;

-- ── 1. Missing tables ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   UUID,
  old_value   JSONB,
  new_value   JSONB,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user    ON public.audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity  ON public.audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS public.task_attachments (
  id           UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  task_id      UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  file_name    TEXT NOT NULL,
  file_url     TEXT NOT NULL,
  file_size    INTEGER,
  uploaded_by  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.audit_logs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_attachments ENABLE ROW LEVEL SECURITY;

-- ── 2. Policies ──────────────────────────────────────────────────────────────

-- users: staff see everyone (needed for assigning tasks, chat, reports);
-- a client sees only their own row; only an admin can change users.
SELECT pg_temp.drop_all_policies('users');
CREATE POLICY "users_staff_read" ON public.users FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY "users_read_own"   ON public.users FOR SELECT TO authenticated USING (id = auth.uid());
CREATE POLICY "users_admin_all"  ON public.users FOR ALL    TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin') WITH CHECK (public.get_user_role(auth.uid()) = 'admin');

-- customers: admin manages, employees read. (Clients read their data via /api/portal.)
SELECT pg_temp.drop_all_policies('customers');
CREATE POLICY "customers_admin_all"     ON public.customers FOR ALL    TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin') WITH CHECK (public.get_user_role(auth.uid()) = 'admin');
CREATE POLICY "customers_employee_read" ON public.customers FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) = 'employee');

-- Tables that were open to every signed-in user: now staff only, same access as before for staff.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customer_phones', 'subtasks', 'documents', 'task_attachments',
    'chat_conversations', 'chat_participants', 'chat_messages', 'chat_reactions',
    'meetings', 'meeting_participants'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      PERFORM pg_temp.drop_all_policies(t);
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.is_staff()) WITH CHECK (public.is_staff())',
        t || '_staff_all', t);
    END IF;
  END LOOP;
END $$;

-- chat_message_reads: staff read; each user records only their own reads.
DO $$
BEGIN
  IF to_regclass('public.chat_message_reads') IS NOT NULL THEN
    PERFORM pg_temp.drop_all_policies('chat_message_reads');
    CREATE POLICY "chat_message_reads_staff_read" ON public.chat_message_reads FOR SELECT TO authenticated USING (public.is_staff());
    CREATE POLICY "chat_message_reads_own_insert" ON public.chat_message_reads FOR INSERT TO authenticated
      WITH CHECK (user_id = auth.uid() AND public.is_staff());
  END IF;
END $$;

-- Audit logs: admin only (the server writes them with the service key).
SELECT pg_temp.drop_all_policies('audit_logs');
CREATE POLICY "audit_logs_admin_all" ON public.audit_logs FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin') WITH CHECK (public.get_user_role(auth.uid()) = 'admin');

-- system_settings: staff read, admin writes.
SELECT pg_temp.drop_all_policies('system_settings');
CREATE POLICY "system_settings_staff_read"  ON public.system_settings FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY "system_settings_admin_all"   ON public.system_settings FOR ALL    TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin') WITH CHECK (public.get_user_role(auth.uid()) = 'admin');

-- Storage: the "attachments" bucket was writable/deletable by any signed-in user,
-- clients included. Staff only now; clients upload through /api/upload (server).
DO $$
DECLARE p RECORD;
BEGIN
  FOR p IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (COALESCE(qual, '') ILIKE '%attachments%' OR COALESCE(with_check, '') ILIKE '%attachments%')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', p.policyname);
  END LOOP;
END $$;
CREATE POLICY "attachments_staff_all" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'attachments' AND public.is_staff())
  WITH CHECK (bucket_id = 'attachments' AND public.is_staff());

COMMIT;

-- ── Check (optional): list the policies now in force ─────────────────────────
-- SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename;
