/**
 * The daily recurring-task job, independent of the database client so it can be
 * tested. The route in /api/cron/recurring-tasks plugs in Supabase.
 *
 * A series is the first task plus every task created from it (recurrence_parent_id).
 * The newest task in the series holds the current settings: editing it (title,
 * assignee, recurrence rule, turning recurrence off) changes what comes next.
 */
import { dueOccurrences, isDateString, RecurrenceRule } from "@/lib/recurrence";
import { israelDateString } from "@/lib/utils";

export interface SeriesRow {
  id: string;
  recurrence_parent_id: string | null;
  is_recurring: boolean | null;
  recurrence_type: string | null;
  recurrence_interval: number | null;
  recurrence_days: string[] | null;
  recurrence_month_day?: number | null;
  recurrence_end_type: string | null;
  recurrence_end_date: string | null;
  recurrence_end_count: number | null;
  due_date: string | null;
  start_date?: string | null;
  occurrence_date?: string | null;
  created_at: string;
  // copied to each new task
  customer_id: string | null;
  project_id: string | null;
  assigned_user_id: string | null;
  title: string;
  description: string | null;
  priority: string | null;
  notes: string | null;
  notify_client_on_complete: boolean | null;
  created_by: string | null;
}

export interface RecurringRepo {
  loadSeriesRows(): Promise<SeriesRow[]>;
  /** Insert a task. Returns "duplicate" when that day already exists in the series. */
  insertTask(row: Record<string, unknown>): Promise<{ id: string } | "duplicate">;
  copySubtasks(fromTaskId: string, toTaskId: string): Promise<void>;
}

export interface RunResult {
  series: number;
  created: number;
  skipped: number;
  failed: number;
  failures: { seriesId: string; date?: string; error: string }[];
}

const TYPES = new Set(["daily", "weekly", "monthly", "yearly", "custom", "weekdays"]);

function dayOf(row: SeriesRow): string {
  const d = (row.occurrence_date || row.due_date || "").slice(0, 10);
  return isDateString(d) ? d : israelDateString(new Date(row.created_at));
}

export function groupSeries(rows: SeriesRow[]): Map<string, SeriesRow[]> {
  const map = new Map<string, SeriesRow[]>();
  for (const r of rows) {
    const key = r.recurrence_parent_id ?? r.id;
    const list = map.get(key);
    if (list) list.push(r); else map.set(key, [r]);
  }
  for (const list of map.values()) {
    list.sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || a.created_at.localeCompare(b.created_at));
  }
  return map;
}

export function ruleOf(row: SeriesRow): RecurrenceRule | null {
  if (!row.is_recurring || !row.recurrence_type || !TYPES.has(row.recurrence_type)) return null;
  return {
    type: row.recurrence_type as RecurrenceRule["type"],
    interval: row.recurrence_interval,
    days: row.recurrence_days,
    monthDay: row.recurrence_month_day ?? null,
    endType: (row.recurrence_end_type as RecurrenceRule["endType"]) ?? "never",
    endDate: row.recurrence_end_date?.slice(0, 10) ?? null,
    endCount: row.recurrence_end_count,
  };
}

function newTaskFrom(template: SeriesRow, seriesId: string, date: string): Record<string, unknown> {
  return {
    customer_id: template.customer_id,
    project_id: template.project_id,
    assigned_user_id: template.assigned_user_id,
    title: template.title,
    description: template.description,
    priority: template.priority,
    notes: template.notes,
    notify_client_on_complete: template.notify_client_on_complete ?? false,
    created_by: template.created_by,
    status: "new",
    start_date: template.start_date ? date : null,
    due_date: date,
    occurrence_date: date,
    is_recurring: true,
    recurrence_type: template.recurrence_type,
    recurrence_interval: template.recurrence_interval,
    recurrence_days: template.recurrence_days,
    recurrence_month_day: template.recurrence_month_day ?? null,
    recurrence_end_type: template.recurrence_end_type,
    recurrence_end_date: template.recurrence_end_date,
    recurrence_end_count: template.recurrence_end_count,
    recurrence_parent_id: seriesId,
  };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
}

/** Create every task that is due by `today`. One failure never stops the others. */
export async function runRecurringTasks(repo: RecurringRepo, today: string, catchUpDays = 7): Promise<RunResult> {
  const result: RunResult = { series: 0, created: 0, skipped: 0, failed: 0, failures: [] };
  const rows = await repo.loadSeriesRows();

  for (const [seriesId, list] of groupSeries(rows)) {
    try {
      const latest = list[list.length - 1];
      const rule = ruleOf(latest);
      if (!rule) continue;
      result.series++;

      const dates = dueOccurrences({
        rule,
        anchor: dayOf(list[0]),
        lastDate: dayOf(latest),
        today,
        existingCount: list.length,
        catchUpDays,
      });

      for (const date of dates) {
        try {
          const res = await repo.insertTask(newTaskFrom(latest, seriesId, date));
          if (res === "duplicate") { result.skipped++; continue; }
          result.created++;
          try {
            await repo.copySubtasks(latest.id, res.id);
          } catch (e) {
            // The task exists; only its checklist is missing. Report it, keep going.
            result.failures.push({ seriesId, date, error: "subtasks: " + errText(e) });
          }
        } catch (e) {
          result.failed++;
          result.failures.push({ seriesId, date, error: errText(e) });
        }
      }
    } catch (e) {
      result.failed++;
      result.failures.push({ seriesId, error: errText(e) });
    }
  }
  return result;
}
