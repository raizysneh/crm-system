-- ============================================================
-- Migration 006: two-factor login by email code
--
-- * users.two_factor_enabled: turned on/off by an admin only.
-- * After the password step, a 6-digit code is emailed; the login session
--   (JWT claim session_id) counts as verified only after the code is entered.
-- * Until then the database itself refuses data: get_user_role() returns NULL
--   for an unverified session, so every role-based policy denies access.
-- Safe to run more than once.
-- ============================================================

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Pending codes, one per login session. Only the server (service role) touches it.
CREATE TABLE IF NOT EXISTS public.mfa_email_codes (
  session_id  UUID PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.mfa_email_codes ENABLE ROW LEVEL SECURITY;

-- Login sessions that passed the email code.
CREATE TABLE IF NOT EXISTS public.mfa_verified_sessions (
  session_id  UUID PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.mfa_verified_sessions ENABLE ROW LEVEL SECURITY;
-- (No policies on purpose: users cannot read or write these tables directly.)

-- TRUE when the current session may use the system: either 2FA is off for this
-- user, or this login session already passed the email code.
CREATE OR REPLACE FUNCTION public.mfa_ok()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT COALESCE((SELECT u.two_factor_enabled FROM public.users u WHERE u.id = auth.uid()), FALSE)
      OR EXISTS (
        SELECT 1 FROM public.mfa_verified_sessions v
        WHERE v.user_id = auth.uid()
          AND v.session_id::text = (auth.jwt() ->> 'session_id')
      );
$$;
GRANT EXECUTE ON FUNCTION public.mfa_ok() TO authenticated;

-- Every role-based policy goes through this function: an unverified session
-- gets no role, so it sees and changes nothing.
CREATE OR REPLACE FUNCTION public.get_user_role(user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.role FROM public.users u
  WHERE u.id = user_id
    AND (user_id IS DISTINCT FROM auth.uid() OR public.mfa_ok());
$$;

-- The few policies that check only "own rows" get the same gate.
DROP POLICY IF EXISTS "Notifications own" ON public.notifications;
CREATE POLICY "Notifications own" ON public.notifications FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.mfa_ok());

DO $$
BEGIN
  IF to_regclass('public.chat_message_reads') IS NOT NULL THEN
    DROP POLICY IF EXISTS "chat_message_reads_own_insert" ON public.chat_message_reads;
    CREATE POLICY "chat_message_reads_own_insert" ON public.chat_message_reads FOR INSERT TO authenticated
      WITH CHECK (user_id = auth.uid() AND public.mfa_ok());
  END IF;
END $$;
