import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { format, formatDuration, intervalToDuration } from "date-fns";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ── Calendar dates ─────────────────────────────────────────────────────────
// Never use toISOString() to get a "YYYY-MM-DD" date: it converts to UTC first,
// and in Israel (UTC+2/+3) local midnight is still the previous day in UTC —
// e.g. "1st of the month" came out as the last day of the previous month.

/** The local calendar date of `d` as YYYY-MM-DD (browser time zone). */
export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Start/end of a local calendar day (YYYY-MM-DD) as UTC instants, for timestamp queries. */
export function localDayStartISO(date: string): string {
  return new Date(`${date}T00:00:00`).toISOString();
}
export function localDayEndISO(date: string): string {
  return new Date(`${date}T23:59:59.999`).toISOString();
}

/** Today's date in Israel as YYYY-MM-DD — for server code, which runs in UTC. */
export function israelDateString(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);
}

// ── Israel calendar (independent of the computer's own time zone) ──────────

const IL_TZ = "Asia/Jerusalem";

/** Israel's UTC offset in minutes at instant `t` (120 in winter, 180 in summer). */
function israelOffsetMinutes(t: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: IL_TZ, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(t));
  const n = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const asUTC = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((asUTC - Math.floor(t / 1000) * 1000) / 60000);
}

/** The UTC instant of Israel local wall-clock time on `date` (YYYY-MM-DD). */
function israelWallTimeToISO(date: string, h: number, m: number, s: number, ms: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, m, s, ms);
  // Two passes so the offset is the one in force at that moment (DST changes).
  const first = wall - israelOffsetMinutes(wall) * 60000;
  return new Date(wall - israelOffsetMinutes(first) * 60000).toISOString();
}

/** Start / end of an Israel calendar day as UTC instants, for timestamp queries. */
export function israelDayStartISO(date: string): string {
  return israelWallTimeToISO(date, 0, 0, 0, 0);
}
export function israelDayEndISO(date: string): string {
  return israelWallTimeToISO(date, 23, 59, 59, 999);
}

/** Shift an Israel calendar date (YYYY-MM-DD) by whole days. */
export function addDaysToDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10); // pure date arithmetic in UTC: no zone shift
}

/** First and last day of the Israel month that is `offset` months from now. */
export function israelMonthRange(offset = 0, now: Date = new Date()): { from: string; to: string } {
  const [y, m] = israelDateString(now).split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  const last = new Date(Date.UTC(y, m + offset, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

/**
 * Start date (YYYY-MM-DD, Israel calendar) of a customer's current package period.
 * The period renews on `renewalDay` each month (clamped to the month's length).
 */
export function packagePeriodStart(renewalDay = 1, now: Date = new Date()): string {
  const [y, m, d] = israelDateString(now).split("-").map(Number);
  const day = Math.min(Math.max(renewalDay || 1, 1), 31);
  const clamp = (yy: number, mm: number) => Math.min(day, new Date(Date.UTC(yy, mm, 0)).getUTCDate());
  let py = y, pm = m;
  if (d < clamp(y, m)) { pm -= 1; if (pm === 0) { pm = 12; py -= 1; } }
  return `${py}-${String(pm).padStart(2, "0")}-${String(clamp(py, pm)).padStart(2, "0")}`;
}

export function formatDate(date: string | Date, fmt = "dd/MM/yyyy") {
  return format(new Date(date), fmt);
}

export function formatDateTime(date: string | Date) {
  return format(new Date(date), "dd/MM/yyyy HH:mm");
}

export function formatTime(date: string | Date) {
  return format(new Date(date), "HH:mm");
}

export function formatDurationSeconds(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatHours(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h === 0 && m === 0) return `${s} שנ'`;
  if (h === 0) return `${m}:${String(s).padStart(2, "0")} דק'`;
  return `${h}:${String(m).padStart(2, "0")} שע'`;
}

export function secondsToHoursDecimal(seconds: number): number {
  return Math.round((seconds / 3600) * 100) / 100;
}

export function hoursToSeconds(hours: number): number {
  return hours * 3600;
}

export function getStatusColor(status: string): string {
  const colors: Record<string, string> = {
    active: "bg-green-100 text-green-800",
    new: "bg-blue-100 text-blue-800",
    in_progress: "bg-blue-100 text-blue-800",
    pending: "bg-yellow-100 text-yellow-800",
    completed: "bg-green-100 text-green-800",
    cancelled: "bg-gray-100 text-gray-800",
    inactive: "bg-gray-100 text-gray-800",
  };
  return colors[status] || "bg-gray-100 text-gray-800";
}

export function getStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    active: "פעיל",
    new: "חדש",
    in_progress: "בטיפול",
    pending: "ממתין",
    completed: "הושלם",
    cancelled: "בוטל",
    inactive: "לא פעיל",
    high: "גבוהה",
    medium: "בינונית",
    low: "נמוכה",
    admin: "מנהל מערכת",
    employee: "עובד",
    client: "לקוח",
  };
  return labels[status] || status;
}

export function getPriorityColor(priority: string): string {
  const colors: Record<string, string> = {
    high: "bg-red-100 text-red-800",
    medium: "bg-yellow-100 text-yellow-800",
    low: "bg-green-100 text-green-800",
  };
  return colors[priority] || "bg-gray-100 text-gray-800";
}

export function getInitials(name: string): string {
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .substring(0, 2)
    .toUpperCase();
}

// A task due today isn't overdue yet — only starting the day after its due
// date. Compares calendar dates (not exact timestamps) to avoid a task
// flipping to "overdue" the instant midnight passes on its own due date.
export function isOverdue(dueDate: string): boolean {
  const [y, m, d] = dueDate.split("T")[0].split("-").map(Number);
  const due = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return due < today;
}

export function truncate(str: string, n: number): string {
  return str.length > n ? str.substring(0, n - 1) + "..." : str;
}
