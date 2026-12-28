import { beforeEach, describe, expect, it, vi } from "vitest";

// The browser's localStorage, in memory.
const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
};
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("window", { localStorage: storage });
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const { useTimerStore, readAlive, markAlive, getTimerDisplaySeconds, SHUTDOWN_GAP_MS } = await import("@/store/timerStore");

// The same check the app runs every 30 seconds and when the window comes back.
function guardCheck(now: number) {
  const last = readAlive();
  let backup = null;
  if (last && now - last > SHUTDOWN_GAP_MS) backup = useTimerStore.getState().pauseAllAt(last);
  markAlive(now);
  return backup;
}

const T0 = new Date("2026-12-28T08:00:00Z").getTime();

describe("timer when the computer shuts down", () => {
  beforeEach(() => {
    store.clear();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    useTimerStore.setState({ timers: [], activeTimer: null });
  });

  it("stops at the moment the computer went off, and keeps that time", () => {
    useTimerStore.getState().startTimer({ customer_id: "c1", customer_name: "לקוח" });
    // Working 40 minutes: the app stamps "alive" every 30 seconds.
    for (let s = 30; s <= 40 * 60; s += 30) { vi.setSystemTime(T0 + s * 1000); guardCheck(Date.now()); }
    // Computer off for an hour, then on again.
    vi.setSystemTime(T0 + 40 * 60_000 + 60 * 60_000);
    const backup = guardCheck(Date.now());

    const t = useTimerStore.getState().timers[0];
    expect(backup).not.toBeNull();
    expect(t.is_paused).toBe(true);
    expect(getTimerDisplaySeconds(t)).toBe(40 * 60);       // 40 minutes, not 1:40
    // It stays stopped: more time passes, the count does not grow.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(getTimerDisplaySeconds(useTimerStore.getState().timers[0])).toBe(40 * 60);
  });

  it("the timer is written to the browser's storage, so it survives the restart", () => {
    useTimerStore.getState().startTimer({ customer_id: "c1" });
    const saved = JSON.parse(store.get("crm-timer")!);
    expect(saved.state.timers[0].customer_id).toBe("c1");
    expect(saved.state.timers[0].is_paused).toBe(false);
  });

  it("a short break (under 5 minutes) does not stop the timer", () => {
    useTimerStore.getState().startTimer({ customer_id: "c1" });
    guardCheck(T0);
    vi.setSystemTime(T0 + 3 * 60_000);
    expect(guardCheck(Date.now())).toBeNull();
    expect(useTimerStore.getState().timers[0].is_paused).toBe(false);
  });

  it("'I did not shut down' puts the full time back", () => {
    useTimerStore.getState().startTimer({ customer_id: "c1" });
    guardCheck(T0);
    vi.setSystemTime(T0 + 60 * 60_000);
    const backup = guardCheck(Date.now())!;
    useTimerStore.getState().restoreTimers(backup);
    const t = useTimerStore.getState().timers[0];
    expect(t.is_paused).toBe(false);
    expect(getTimerDisplaySeconds(t)).toBe(60 * 60);
  });
});

describe("a tab the browser put to sleep is not a shutdown", () => {
  it("decides by how the gap started", async () => {
    const { shouldStopForGap, HEARTBEAT_MS } = await import("@/store/timerStore");
    const last = T0, H = 60 * 60_000;
    // Computer off for 2 hours (no "freeze" before it): stop.
    expect(shouldStopForGap(last + 2 * H, last, null)).toBe(true);
    // Browser put the tab to sleep, person worked in another program for 2 hours: keep running.
    expect(shouldStopForGap(last + 2 * H, last, last)).toBe(false);
    // A freeze from long before the gap (another, earlier sleep) does not count.
    expect(shouldStopForGap(last + 2 * H, last, last - 10 * HEARTBEAT_MS)).toBe(true);
    // Asleep more than 12 hours: stop anyway.
    expect(shouldStopForGap(last + 13 * H, last, last)).toBe(true);
    // Short gaps never stop.
    expect(shouldStopForGap(last + 3 * 60_000, last, null)).toBe(false);
  });
});
