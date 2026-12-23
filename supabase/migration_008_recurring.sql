-- ============================================================================
-- Migration 008: automatic recurring tasks (daily job)
-- ----------------------------------------------------------------------------
-- BACK UP THE DATABASE BEFORE RUNNING (Supabase → Database → Backups).
-- Run in the Supabase SQL editor. Safe to run more than once.
--
-- What it does:
--   1. tasks.occurrence_date: the calendar day a generated task belongs to.
--   2. A unique index on (series, occurrence_date): even if the daily job runs
--      twice at the same moment, the same day is never created twice.
--      Older tasks keep occurrence_date NULL, so they are not affected (there is
--      one old duplicate pair in the data, and it stays as it is).
--   3. tasks.recurrence_month_day: "on day N of the month" for monthly tasks.
--   4. Allows a new recurrence type, "weekdays" (Sunday to Thursday).
--
-- No data is changed or deleted.
--
-- ROLLBACK (undo), if ever needed:
--   BEGIN;
--   DROP INDEX IF EXISTS public.tasks_recurrence_occurrence_uniq;
--   ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_recurrence_type_check;
--   ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_recurrence_month_day_check;
--   ALTER TABLE public.tasks DROP COLUMN IF EXISTS occurrence_date;
--   ALTER TABLE public.tasks DROP COLUMN IF EXISTS recurrence_month_day;
--   COMMIT;
--   (Change any "weekdays" tasks to another type first, or turn their recurrence off.)
-- ============================================================================

BEGIN;

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS occurrence_date date;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS recurrence_month_day smallint;

ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_recurrence_month_day_check;
ALTER TABLE public.tasks ADD CONSTRAINT tasks_recurrence_month_day_check
  CHECK (recurrence_month_day IS NULL OR recurrence_month_day BETWEEN 1 AND 31);

-- Replace whatever CHECK currently limits recurrence_type with one that also allows "weekdays".
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.tasks'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%recurrence_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.tasks DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.tasks ADD CONSTRAINT tasks_recurrence_type_check
  CHECK (recurrence_type IS NULL OR recurrence_type IN ('daily','weekly','monthly','yearly','custom','weekdays'));

CREATE UNIQUE INDEX IF NOT EXISTS tasks_recurrence_occurrence_uniq
  ON public.tasks (recurrence_parent_id, occurrence_date)
  WHERE recurrence_parent_id IS NOT NULL AND occurrence_date IS NOT NULL;

-- The daily job looks series up by these.
CREATE INDEX IF NOT EXISTS tasks_recurring_idx ON public.tasks (is_recurring) WHERE is_recurring;
CREATE INDEX IF NOT EXISTS tasks_recurrence_parent_idx ON public.tasks (recurrence_parent_id) WHERE recurrence_parent_id IS NOT NULL;

COMMIT;
