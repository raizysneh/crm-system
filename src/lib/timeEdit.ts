/**
 * Keeps a time entry's start, end and total consistent while it is edited.
 *
 * The end time is the anchor:
 *  - changing the start or the end recomputes the total;
 *  - changing the total moves the start (end stays where it is).
 * Times are "HH:MM" strings; an end earlier than the start means it ran past midnight.
 */

const DAY_SECS = 24 * 3600;

function toSecs(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 3600 + min * 60;
}

function fromSecs(secs: number): string {
  const s = ((Math.floor(secs) % DAY_SECS) + DAY_SECS) % DAY_SECS;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Seconds from start to end, wrapping past midnight. 0 when either is missing. */
export function durationBetween(start: string, end: string): number {
  const s = toSecs(start), e = toSecs(end);
  if (s === null || e === null) return 0;
  return (((e - s) % DAY_SECS) + DAY_SECS) % DAY_SECS;
}

/** The start time that gives this total, ending at `end`. */
export function startFromEnd(end: string, durationSecs: number): string {
  const e = toSecs(end);
  if (e === null) return "";
  return fromSecs(e - Math.max(0, Math.round(durationSecs)));
}

/** "H:MM:SS", "MM:SS" or plain minutes → seconds. Invalid input → null. */
export function parseDuration(str: string): number | null {
  const t = str.trim();
  if (!t) return null;
  const parts = t.split(":");
  if (parts.length > 3 || parts.some(p => !/^\d+$/.test(p))) return null;
  const n = parts.map(Number);
  if (n.length === 3) return n[0] * 3600 + n[1] * 60 + n[2];
  if (n.length === 2) return n[0] * 3600 + n[1] * 60;   // H:MM
  return n[0] * 60;                                      // minutes
}

/** Seconds → "H:MM:SS". */
export function formatDuration(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/**
 * The ISO times to save. `applyTime(baseISO, "HH:MM")` sets the clock time on the
 * base date. With an end time, the start is end minus the total, so all three agree
 * exactly (seconds included).
 */
export function resolveTimes(opts: {
  startISO: string;
  endISO: string | null;
  startVal: string;
  endVal: string;
  durationSecs: number;
  applyTime: (baseISO: string, hhmm: string) => string;
}): { start_time: string; end_time: string | null; duration: number } {
  const duration = Math.max(0, Math.round(opts.durationSecs));
  if (!opts.endVal) {
    return { start_time: opts.applyTime(opts.startISO, opts.startVal), end_time: opts.endISO, duration };
  }
  const applied = opts.applyTime(opts.endISO || opts.startISO, opts.endVal);
  // End clock time not changed → keep the original end, seconds included.
  const sameMinute = !!opts.endISO &&
    Math.floor(new Date(applied).getTime() / 60000) === Math.floor(new Date(opts.endISO).getTime() / 60000);
  const end = sameMinute ? opts.endISO! : applied;
  const start = new Date(new Date(end).getTime() - duration * 1000).toISOString();
  return { start_time: start, end_time: end, duration };
}
