-- ============================================================================
-- Migration 009: monthly hours reports (PDF)
-- ----------------------------------------------------------------------------
-- BACK UP THE DATABASE BEFORE RUNNING (Supabase → Database → Backups).
-- Run in the Supabase SQL editor. Safe to run more than once. No data is changed.
--
-- What it does:
--   1. A PRIVATE storage bucket "reports". Files are never public: the server
--      hands out short-lived signed links. (The existing "attachments" bucket is
--      public, so reports are not stored there.)
--   2. Table monthly_reports: one row per client per month.
--        status          draft → approved (by the admin)
--        client_visible  the admin decides whether the client sees it in the portal
--   3. RLS: the admin reads everything; a client reads only their own reports,
--      and only when approved AND marked visible. Nobody writes from the browser:
--      all changes go through the server, which checks the role.
--   4. Audit-log trigger, like the other tables.
--
-- ROLLBACK (undo), if ever needed:
--   BEGIN;
--   DROP TABLE IF EXISTS public.monthly_reports;
--   COMMIT;
--   Then, in Storage, empty the "reports" bucket and delete it
--   (Supabase blocks deleting storage rows directly from SQL).
-- ============================================================================

BEGIN;

-- 1. Private bucket (PDF only, up to 10 MB).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reports', 'reports', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760, allowed_mime_types = ARRAY['application/pdf'];
-- No storage policies are added on purpose: only the server (service role) reads
-- and writes this bucket, and users get signed links.

-- 2. Table
CREATE TABLE IF NOT EXISTS public.monthly_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  month           text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  client_visible  boolean NOT NULL DEFAULT false,
  total_seconds   integer NOT NULL DEFAULT 0 CHECK (total_seconds >= 0),
  entry_count     integer NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  storage_path    text NOT NULL,
  generated_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,  -- NULL = the monthly job
  generated_at    timestamptz NOT NULL DEFAULT now(),
  approved_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monthly_reports_customer_month_key UNIQUE (customer_id, month),
  -- A client can only see an approved report.
  CONSTRAINT monthly_reports_visible_needs_approval CHECK (NOT client_visible OR status = 'approved')
);

CREATE INDEX IF NOT EXISTS monthly_reports_month_idx ON public.monthly_reports (month);

-- 3. RLS
ALTER TABLE public.monthly_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS monthly_reports_admin_read ON public.monthly_reports;
CREATE POLICY monthly_reports_admin_read ON public.monthly_reports
  FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) = 'admin');

DROP POLICY IF EXISTS monthly_reports_client_read ON public.monthly_reports;
CREATE POLICY monthly_reports_client_read ON public.monthly_reports
  FOR SELECT TO authenticated
  USING (
    status = 'approved' AND client_visible
    AND public.get_user_role(auth.uid()) = 'client'
    AND customer_id IN (
      SELECT c.id FROM public.customers c
      JOIN public.users u ON lower(u.email) = lower(c.email)
      WHERE u.id = auth.uid()
    )
  );

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.monthly_reports FROM anon, authenticated;

-- 4. Audit log (function from migration_007)
DROP TRIGGER IF EXISTS audit_monthly_reports ON public.monthly_reports;
CREATE TRIGGER audit_monthly_reports
  AFTER INSERT OR UPDATE OR DELETE ON public.monthly_reports
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('monthly_report');

COMMIT;
