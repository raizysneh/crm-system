import { describe, it, expect } from "vitest";
import { durationBetween, startFromEnd, parseDuration, formatDuration, resolveTimes } from "@/lib/timeEdit";

// Sets the clock time in UTC so the test does not depend on the machine's zone.
const applyTime = (base: string, hhmm: string) => {
  const d = new Date(base);
  const [h, m] = hhmm.split(":").map(Number);
  d.setUTCHours(h, m, 0, 0);
  return d.toISOString();
};

describe("timer editing keeps start, end and total in step", () => {
  it("total follows start and end", () => {
    expect(durationBetween("09:00", "10:30")).toBe(5400);
    expect(durationBetween("09:15", "10:30")).toBe(4500);
    expect(durationBetween("23:30", "00:15")).toBe(2700); // past midnight
    expect(durationBetween("", "10:00")).toBe(0);
  });

  it("start follows a new total, end stays", () => {
    expect(startFromEnd("10:30", 3600)).toBe("09:30");
    expect(startFromEnd("00:30", 3600)).toBe("23:30");
    expect(startFromEnd("10:30", 5400 + 30)).toBe("08:59");
  });

  it("reads totals as hours:minutes", () => {
    expect(parseDuration("1:30")).toBe(5400);
    expect(parseDuration("1:30:15")).toBe(5415);
    expect(parseDuration("45")).toBe(2700);
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("")).toBeNull();
    expect(formatDuration(5415)).toBe("1:30:15");
  });

  it("saved times always agree with the saved total", () => {
    const r = resolveTimes({
      startISO: "2026-12-20T09:00:00.000Z", endISO: "2026-12-20T10:00:00.000Z",
      startVal: "09:00", endVal: "10:00", durationSecs: 7200, applyTime,
    });
    expect(r).toEqual({ start_time: "2026-12-20T08:00:00.000Z", end_time: "2026-12-20T10:00:00.000Z", duration: 7200 });
  });

  it("editing only the notes keeps the original seconds", () => {
    const r = resolveTimes({
      startISO: "2026-12-20T09:00:12.000Z", endISO: "2026-12-20T10:00:49.000Z",
      startVal: "09:00", endVal: "10:00", durationSecs: 3637, applyTime,
    });
    expect(r.end_time).toBe("2026-12-20T10:00:49.000Z");
    expect(r.start_time).toBe("2026-12-20T09:00:12.000Z");
  });

  it("a running entry (no end) keeps its start", () => {
    const r = resolveTimes({
      startISO: "2026-12-20T09:00:00.000Z", endISO: null,
      startVal: "08:45", endVal: "", durationSecs: 600, applyTime,
    });
    expect(r).toEqual({ start_time: "2026-12-20T08:45:00.000Z", end_time: null, duration: 600 });
  });
});
