import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toast } from "sonner";

export interface ActiveTimer {
  id: string;
  customer_id?: string;
  customer_name?: string;
  task_id?: string;
  task_title?: string;
  project_id?: string;
  start_time: string;
  // Accumulated seconds from all completed run-segments (not the current one)
  elapsed_seconds: number;
  // Wall-clock timestamp of the last resume (or initial start_time if never paused)
  last_resume_time?: string;
  is_paused: boolean;
}

// True elapsed seconds: accumulated + wall-clock since last resume.
// Works correctly even when the page was closed mid-run.
export function getTimerDisplaySeconds(timer: ActiveTimer): number {
  if (timer.is_paused) return timer.elapsed_seconds;
  if (!timer.last_resume_time) {
    // Old timer from before this tracking was added — use pure wall-clock from start
    return Math.floor((Date.now() - new Date(timer.start_time).getTime()) / 1000);
  }
  const sinceResume = Math.floor((Date.now() - new Date(timer.last_resume_time).getTime()) / 1000);
  return timer.elapsed_seconds + Math.max(0, sinceResume);
}

// ── Shutdown detection ────────────────────────────────────────────────
// While the app is open it stamps "alive" in localStorage (shared by all tabs).
// A gap longer than SHUTDOWN_GAP_MS means nothing was open: the computer was
// off or asleep, or the browser was closed. Running timers then stop at the
// last stamp instead of counting the time nobody was working.
const ALIVE_KEY = "crm-timer-alive";
export const HEARTBEAT_MS = 30_000;
export const SHUTDOWN_GAP_MS = 5 * 60_000;

export function readAlive(): number | null {
  try {
    const v = Number(localStorage.getItem(ALIVE_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}

export function markAlive(at: number = Date.now()) {
  try { localStorage.setItem(ALIVE_KEY, String(at)); } catch { /* storage unavailable */ }
}

// When the browser puts a background tab to sleep (to save memory) it fires a
// "freeze" event first. A gap that starts with a freeze is not a shutdown: the
// computer was on and the person may well have been working in another program.
// Shutting down or putting the computer to sleep fires no freeze.
const FROZEN_KEY = "crm-timer-frozen";
/** A browser-sleep gap longer than this still stops the timer (nobody works 12 hours straight). */
export const MAX_TAB_SLEEP_MS = 12 * 60 * 60_000;

export function readFrozen(): number | null {
  try {
    const v = Number(localStorage.getItem(FROZEN_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}
export function markFrozen(at: number = Date.now()) {
  try { localStorage.setItem(FROZEN_KEY, String(at)); } catch { /* storage unavailable */ }
}
export function clearFrozen() {
  try { localStorage.removeItem(FROZEN_KEY); } catch { /* storage unavailable */ }
}

/** Should running timers stop because of the gap since the app was last alive? */
export function shouldStopForGap(now: number, lastAlive: number | null, frozenAt: number | null): boolean {
  if (!lastAlive || now - lastAlive <= SHUTDOWN_GAP_MS) return false;
  // The gap began with the browser putting the tab to sleep, not with a shutdown.
  const tabSlept = frozenAt !== null && frozenAt >= lastAlive - 2 * HEARTBEAT_MS;
  if (tabSlept && now - lastAlive <= MAX_TAB_SLEEP_MS) return false;
  return true;
}

interface TimerStore {
  timers: ActiveTimer[];
  activeTimer: ActiveTimer | null;
  startTimer: (data?: Partial<Pick<ActiveTimer, "customer_id" | "customer_name" | "task_id" | "task_title" | "project_id">>) => void;
  pauseTimer: (id?: string) => void;
  resumeTimer: (id?: string) => void;
  takeSnapshot: (id?: string) => ActiveTimer | null;
  discardTimer: (id?: string) => void;
  /** Pauses every running timer as of `atMs`. Returns the timers as they were (for undo), or null if none was running. */
  pauseAllAt: (atMs: number) => ActiveTimer[] | null;
  restoreTimers: (timers: ActiveTimer[]) => void;
  tick: () => void;
}

function withActive(timers: ActiveTimer[]) {
  return { timers, activeTimer: timers[0] ?? null };
}

export const useTimerStore = create<TimerStore>()(
  persist(
    (set, get) => ({
      timers: [],
      activeTimer: null,

      startTimer: (data = {}) => {
        // One running/paused timer per customer, no matter which screen it was
        // started from (task card, kanban, reports "continue", etc.).
        if (data.customer_id && get().timers.some(t => t.customer_id === data.customer_id)) {
          toast.error(`כבר יש טיימר פעיל על ${data.customer_name || "הלקוח הזה"}`);
          return;
        }
        markAlive();
        const now = new Date().toISOString();
        const t: ActiveTimer = {
          id: `t_${Date.now()}`,
          ...data,
          start_time: now,
          elapsed_seconds: 0,
          last_resume_time: now,
          is_paused: false,
        };
        set(s => withActive([...s.timers, t]));
      },

      pauseTimer: (id) => {
        set(s => withActive(s.timers.map(t => {
          const isTarget = id ? t.id === id : t.id === s.timers[0]?.id;
          if (!isTarget || t.is_paused) return t;
          const base = t.last_resume_time ?? t.start_time;
          const sinceResume = Math.floor((Date.now() - new Date(base).getTime()) / 1000);
          return { ...t, is_paused: true, elapsed_seconds: t.elapsed_seconds + Math.max(0, sinceResume) };
        })));
      },

      resumeTimer: (id) => {
        markAlive();
        const now = new Date().toISOString();
        set(s => withActive(s.timers.map(t => {
          const isTarget = id ? t.id === id : t.id === s.timers[0]?.id;
          if (!isTarget) return t;
          return { ...t, is_paused: false, last_resume_time: now };
        })));
      },

      takeSnapshot: (id) => {
        const timers = get().timers;
        const target = id ? timers.find(t => t.id === id) : timers[0];
        if (!target) return null;
        // Finalize elapsed_seconds with wall-clock time before removing
        const finalElapsed = getTimerDisplaySeconds(target);
        const snapshot: ActiveTimer = { ...target, elapsed_seconds: finalElapsed, is_paused: true };
        set(s => withActive(s.timers.filter(t => t.id !== target.id)));
        return snapshot;
      },

      discardTimer: (id) => {
        set(s => {
          const targetId = id ?? s.timers[0]?.id;
          return withActive(s.timers.filter(t => t.id !== targetId));
        });
      },

      pauseAllAt: (atMs) => {
        const before = get().timers;
        if (!before.some(t => !t.is_paused)) return null;
        set(withActive(before.map(t => {
          if (t.is_paused) return t;
          const base = new Date(t.last_resume_time ?? t.start_time).getTime();
          const ran = Math.floor((atMs - base) / 1000);
          return { ...t, is_paused: true, elapsed_seconds: t.elapsed_seconds + Math.max(0, ran) };
        })));
        return before;
      },

      // Undo of pauseAllAt: puts back the timers it paused (those still present).
      restoreTimers: (timers) => set(s => withActive(s.timers.map(t =>
        timers.find(b => b.id === t.id && !b.is_paused) ?? t
      ))),

      // tick is kept for backward compat but display no longer depends on it
      tick: () => {},
    }),
    {
      name: "crm-timer",
      partialize: s => ({ timers: s.timers, activeTimer: s.activeTimer }),
    }
  )
);
