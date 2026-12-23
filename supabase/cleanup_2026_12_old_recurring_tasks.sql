-- ============================================================================
-- Cleanup: remove five old recurring tasks that are no longer relevant
-- ----------------------------------------------------------------------------
-- Approved by the owner on 2026-12-23. This is a DATA change (it deletes rows).
-- BACK UP THE DATABASE BEFORE RUNNING (Supabase → Database → Backups).
--
-- The five series:
--   משימות קבועות כל בוקר · משימות כל בוקר - ריסטרט · להכין מייל לעושים ריסטרט
--   לשנות מייל בנוכחות של חד יומית קריית גת · לעבור על סדנאות שמעודכן הכל במערכת
--
-- What it does:
--   1. Turns recurrence off on every task in these series, so nothing repeats.
--   2. Tasks that have logged hours (5 tasks, 27.6 hours) are KEPT, detached from
--      the series, so the hours stay in reports and in client package usage.
--   3. Every other task in these series (60 tasks) is deleted, with its subtasks.
--
-- Undo: only by restoring the backup. The deleted rows are also recorded in the
-- audit log (old_value holds each deleted task).
-- ============================================================================

BEGIN;

CREATE TEMP TABLE cleanup_series ON COMMIT DROP AS
SELECT id FROM public.tasks
WHERE id IN (
  '4b7fe8a4-00d5-4e88-b0da-6e9455f4e5f7',
  '10f0d9c6-6e21-404f-9395-0b243baa22ae',
  '8124520f-89b0-4cbf-ae2f-4a19f694f297',
  '030013ee-d204-49a7-a596-42d2fd57eb63',
  '6815bb11-acf8-4edd-ad5b-6e37c60e9174'
)
OR recurrence_parent_id IN (
  '4b7fe8a4-00d5-4e88-b0da-6e9455f4e5f7',
  '10f0d9c6-6e21-404f-9395-0b243baa22ae',
  '8124520f-89b0-4cbf-ae2f-4a19f694f297',
  '030013ee-d204-49a7-a596-42d2fd57eb63',
  '6815bb11-acf8-4edd-ad5b-6e37c60e9174'
);

-- 1+2. Keep the tasks that have hours: stop recurrence and detach them.
UPDATE public.tasks t
SET is_recurring = false, recurrence_parent_id = NULL
WHERE t.id IN (SELECT id FROM cleanup_series)
  AND EXISTS (SELECT 1 FROM public.time_entries e WHERE e.task_id = t.id);

-- 3. Delete the rest (subtasks first, in case they don't cascade).
CREATE TEMP TABLE cleanup_delete ON COMMIT DROP AS
SELECT s.id FROM cleanup_series s
WHERE NOT EXISTS (SELECT 1 FROM public.time_entries e WHERE e.task_id = s.id);

DELETE FROM public.subtasks WHERE task_id IN (SELECT id FROM cleanup_delete);
-- Children first, then the series roots.
DELETE FROM public.tasks WHERE id IN (SELECT id FROM cleanup_delete) AND recurrence_parent_id IS NOT NULL;
DELETE FROM public.tasks WHERE id IN (SELECT id FROM cleanup_delete);

-- Result: expect remaining_to_delete = 0 and kept_with_hours = 5.
SELECT
  (SELECT count(*) FROM public.tasks WHERE id IN (SELECT id FROM cleanup_delete)) AS remaining_to_delete,
  (SELECT count(*) FROM public.tasks WHERE id IN (SELECT id FROM cleanup_series))  AS kept_with_hours;

COMMIT;
