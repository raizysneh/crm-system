/**
 * Recurring-task rules, worked out on calendar dates ("YYYY-MM-DD", Israel days).
 * Pure functions: no database, no clock. All arithmetic is in UTC on date-only
 * values, so daylight-saving changes never shift a day.
 */

export type RecurrenceType = "daily" | "weekly" | "monthly" | "yearly" | "custom" | "weekdays";

export interface RecurrenceRule {
  type: RecurrenceType;
  interval?: number | null;      // every N days / weeks / months / years
  days?: string[] | null;        // weekly: "sun".."sat"
  monthDay?: number | null;      // monthly: 1..31 (clamped to the month's last day)
  endType?: "never" | "date" | "count" | null;
  endDate?: string | null;       // last allowed date, inclusive
  endCount?: number | null;      // total tasks in the series, the first one included
}

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Israeli work week: Sunday to Thursday. */
const WEEKDAYS = [0, 1, 2, 3, 4];
const DAY_MS = 86_400_000;

export function isDateString(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function toUTC(date: string): Date { return new Date(date + "T00:00:00Z"); }
function fmt(d: Date): string { return d.toISOString().slice(0, 10); }

export function addDays(date: string, n: number): string {
  return fmt(new Date(toUTC(date).getTime() + n * DAY_MS));
}
function daysBetween(a: string, b: string): number {
  return Math.round((toUTC(b).getTime() - toUTC(a).getTime()) / DAY_MS);
}
function daysInMonth(y: number, m0: number): number {
  return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
}
function intervalOf(rule: RecurrenceRule): number {
  const n = Math.floor(Number(rule.interval));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 1000) : 1;
}

/** Does the series (started on `anchor`) have an occurrence on `date`? */
export function occursOn(rule: RecurrenceRule, anchor: string, date: string): boolean {
  if (date < anchor) return false;
  const iv = intervalOf(rule);
  const a = toUTC(anchor), d = toUTC(date);

  switch (rule.type) {
    case "daily":
    case "custom":
      return daysBetween(anchor, date) % iv === 0;

    case "weekdays":
      return WEEKDAYS.includes(d.getUTCDay());

    case "weekly": {
      const wanted = (rule.days ?? [])
        .map(k => DAY_KEYS.indexOf(k)).filter(i => i >= 0);
      const days = wanted.length ? wanted : [a.getUTCDay()];
      if (!days.includes(d.getUTCDay())) return false;
      // Weeks start on Sunday; count whole weeks between the two Sundays.
      const weekA = addDays(anchor, -a.getUTCDay());
      const weekD = addDays(date, -d.getUTCDay());
      return (daysBetween(weekA, weekD) / 7) % iv === 0;
    }

    case "monthly": {
      const months = (d.getUTCFullYear() - a.getUTCFullYear()) * 12 + (d.getUTCMonth() - a.getUTCMonth());
      if (months % iv !== 0) return false;
      const want = rule.monthDay && rule.monthDay >= 1 && rule.monthDay <= 31 ? rule.monthDay : a.getUTCDate();
      // The 31st falls on the last day of shorter months (30th, 28th/29th).
      return d.getUTCDate() === Math.min(want, daysInMonth(d.getUTCFullYear(), d.getUTCMonth()));
    }

    case "yearly": {
      const years = d.getUTCFullYear() - a.getUTCFullYear();
      if (years % iv !== 0 || d.getUTCMonth() !== a.getUTCMonth()) return false;
      // 29 February falls on the 28th in non-leap years.
      return d.getUTCDate() === Math.min(a.getUTCDate(), daysInMonth(d.getUTCFullYear(), d.getUTCMonth()));
    }

    default:
      return false;
  }
}

/** Is `date` past the series' end date? (The count limit is checked separately.) */
export function pastEndDate(rule: RecurrenceRule, date: string): boolean {
  return rule.endType === "date" && isDateString(rule.endDate) && date > rule.endDate;
}

/**
 * The dates the daily job should create a task for.
 *
 * - only dates after `lastDate` (the newest task already in the series), so a task
 *   someone deleted is never brought back and nothing is created twice;
 * - only up to `today`: tasks appear on their day, not in advance;
 * - missed days are caught up, but at most `catchUpDays` back;
 * - stops at the end date, and at the count limit (`existingCount` tasks already exist).
 */
export function dueOccurrences(opts: {
  rule: RecurrenceRule;
  anchor: string;
  lastDate: string;
  today: string;
  existingCount: number;
  catchUpDays?: number;
}): string[] {
  const { rule, anchor, lastDate, today, existingCount } = opts;
  const catchUp = Math.max(1, opts.catchUpDays ?? 7);
  if (![anchor, lastDate, today].every(isDateString)) return [];

  let room = Infinity;
  if (rule.endType === "count") {
    const limit = Math.floor(Number(rule.endCount));
    if (!Number.isFinite(limit) || limit < 1) return [];
    room = limit - existingCount;
    if (room <= 0) return [];
  }

  const earliest = addDays(today, -(catchUp - 1));
  let from = addDays(lastDate, 1);
  if (from < earliest) from = earliest;
  if (from < anchor) from = anchor;

  const out: string[] = [];
  for (let d = from; d <= today && out.length < room; d = addDays(d, 1)) {
    if (pastEndDate(rule, d)) break;
    if (occursOn(rule, anchor, d)) out.push(d);
  }
  return out;
}

const ALL_TYPES: RecurrenceType[] = ["daily", "weekly", "monthly", "yearly", "custom", "weekdays"];
const intIn = (v: unknown, lo: number, hi: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** Fields only the server may set on a task. */
export const SERVER_ONLY_TASK_FIELDS = ["id", "created_at", "updated_at", "occurrence_date", "recurrence_parent_id", "due_reminder_sent_at"];

/**
 * Checks the recurrence fields a client sent (create or update), in place.
 * Returns a Hebrew error for the user, or null when everything is valid.
 */
export function validateRecurrenceInput(data: Record<string, unknown>): string | null {
  const has = (k: string) => k in data && data[k] !== null && data[k] !== undefined;
  if ("is_recurring" in data && typeof data.is_recurring !== "boolean") return "ערך לא תקין למשימה חוזרת";
  if (has("recurrence_type") && !ALL_TYPES.includes(data.recurrence_type as RecurrenceType)) return "סוג חזרה לא תקין";
  if (has("recurrence_interval") && !intIn(data.recurrence_interval, 1, 365)) return "מרווח החזרה חייב להיות מספר בין 1 ל-365";
  if (has("recurrence_days")) {
    const d = data.recurrence_days;
    if (!Array.isArray(d) || d.some(x => !DAY_KEYS.includes(x as string))) return "ימי השבוע לא תקינים";
    data.recurrence_days = Array.from(new Set(d as string[]));
  }
  if (has("recurrence_month_day") && !intIn(data.recurrence_month_day, 1, 31)) return "היום בחודש חייב להיות בין 1 ל-31";
  if (has("recurrence_end_type") && !["never", "date", "count"].includes(data.recurrence_end_type as string)) return "סוג סיום לא תקין";
  if (has("recurrence_end_date") && !isDateString(data.recurrence_end_date)) return "תאריך הסיום לא תקין";
  if (has("recurrence_end_count") && !intIn(data.recurrence_end_count, 1, 1000)) return "מספר הפעמים חייב להיות בין 1 ל-1000";

  if (data.is_recurring === true) {
    if (!has("recurrence_type")) return "יש לבחור תדירות למשימה החוזרת";
    if (data.recurrence_end_type === "date" && !has("recurrence_end_date")) return "יש לבחור תאריך סיום";
    if (data.recurrence_end_type === "count" && !has("recurrence_end_count")) return "יש לבחור מספר פעמים";
  }
  return null;
}
