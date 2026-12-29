-- migration_011: fix the times of the three meetings saved before the time-zone fix
--
-- Until now the meeting form sent "2026-07-19T11:30:00" with no time zone, so
-- the database stored it as 11:30 UTC, but the user meant 11:30 Israel time.
-- The new form sends a real instant, so only these three older rows need fixing.
-- Each is read as Israel wall-clock time and turned into the correct instant
-- (e.g. summer: 11:30Z -> 08:30Z, which is shown as 11:30 in Israel).
--
-- Run ONCE. Running it again shifts them back by another 2-3 hours.
--
-- Rollback (restores the previous stored values):
--   update public.meetings
--      set start_time = (start_time at time zone 'Asia/Jerusalem') at time zone 'UTC',
--          end_time   = (end_time   at time zone 'Asia/Jerusalem') at time zone 'UTC'
--    where id in ('7e1aadbc-7e64-4d0a-9995-451fdef7403c',
--                 '1e3280b3-42de-42af-9679-0acfacdc19b2',
--                 '8f26e9d6-7020-471f-b0a0-dfffcbe2b107');

update public.meetings
   set start_time = (start_time at time zone 'UTC') at time zone 'Asia/Jerusalem',
       end_time   = (end_time   at time zone 'UTC') at time zone 'Asia/Jerusalem'
 where id in ('7e1aadbc-7e64-4d0a-9995-451fdef7403c',
              '1e3280b3-42de-42af-9679-0acfacdc19b2',
              '8f26e9d6-7020-471f-b0a0-dfffcbe2b107');

-- Check: the hours should now show as the time the meeting was meant for
select title,
       to_char(start_time at time zone 'Asia/Jerusalem', 'YYYY-MM-DD HH24:MI') as start_israel,
       to_char(end_time   at time zone 'Asia/Jerusalem', 'YYYY-MM-DD HH24:MI') as end_israel
  from public.meetings
 order by start_time;
