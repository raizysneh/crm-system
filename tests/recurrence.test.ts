import { describe, it, expect, vi, beforeEach } from "vitest";
import { occursOn, dueOccurrences, validateRecurrenceInput, RecurrenceRule } from "@/lib/recurrence";
import { runRecurringTasks, RecurringRepo, SeriesRow } from "@/lib/recurringJob";

const dates = (rule: RecurrenceRule, anchor: string, from: string, to: string) => {
  const out: string[] = [];
  for (let d = new Date(from + "T00:00:00Z"); d <= new Date(to + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
    const s = d.toISOString().slice(0, 10);
    if (occursOn(rule, anchor, s)) out.push(s);
  }
  return out;
};

describe("recurrence rules", () => {
  it("daily and every N days", () => {
    expect(dates({ type: "daily" }, "2026-12-01", "2026-12-01", "2026-12-04")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(dates({ type: "custom", interval: 3 }, "2026-12-01", "2026-12-01", "2026-12-10")).toEqual(["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"]);
  });

  it("weekdays are Sunday to Thursday", () => {
    // 2026-12-20 is a Sunday
    expect(dates({ type: "weekdays" }, "2026-12-20", "2026-12-20", "2026-12-26")).toEqual(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]);
  });

  it("weekly on chosen days, every 2 weeks", () => {
    const rule: RecurrenceRule = { type: "weekly", interval: 2, days: ["mon", "wed"] };
    expect(dates(rule, "2026-12-20", "2026-12-20", "2027-01-09")).toEqual(["2026-12-21", "2026-12-23", "2027-01-04", "2027-01-06"]);
  });

  it("weekly with no days repeats on the first task's weekday", () => {
    expect(dates({ type: "weekly" }, "2026-12-23", "2026-12-23", "2027-01-07")).toEqual(["2026-12-23", "2026-12-30", "2027-01-06"]);
  });

  it("monthly on the 31st falls on the last day of short months", () => {
    const got = dates({ type: "monthly", monthDay: 31 }, "2027-01-31", "2027-01-01", "2027-05-31");
    expect(got).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    expect(dates({ type: "monthly", monthDay: 31 }, "2028-01-31", "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]); // leap year
  });

  it("monthly every 2 months, defaulting to the first task's day", () => {
    expect(dates({ type: "monthly", interval: 2 }, "2027-01-15", "2027-01-01", "2027-06-30")).toEqual(["2027-01-15", "2027-03-15", "2027-05-15"]);
  });

  it("yearly, 29 February on the 28th in other years", () => {
    expect(dates({ type: "yearly" }, "2028-02-29", "2029-02-01", "2029-03-31")).toEqual(["2029-02-28"]);
    expect(dates({ type: "yearly" }, "2028-02-29", "2032-02-01", "2032-03-31")).toEqual(["2032-02-29"]);
  });

  it("not before the first task", () => {
    expect(occursOn({ type: "daily" }, "2026-12-10", "2026-12-09")).toBe(false);
  });
});

describe("which days the job creates", () => {
  const base = { anchor: "2026-12-01", existingCount: 1 };

  it("only today when nothing was missed", () => {
    expect(dueOccurrences({ ...base, rule: { type: "daily" }, lastDate: "2026-12-22", today: "2026-12-23" })).toEqual(["2026-12-23"]);
  });

  it("catches up missed days, at most 7 back", () => {
    expect(dueOccurrences({ ...base, rule: { type: "daily" }, lastDate: "2026-12-20", today: "2026-12-23" }))
      .toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
    expect(dueOccurrences({ ...base, rule: { type: "daily" }, lastDate: "2026-12-01", today: "2026-12-23" })).toHaveLength(7);
  });

  it("never creates in advance, nor a day that already exists", () => {
    expect(dueOccurrences({ ...base, rule: { type: "daily" }, lastDate: "2026-12-23", today: "2026-12-23" })).toEqual([]);
    expect(dueOccurrences({ ...base, rule: { type: "daily" }, lastDate: "2026-12-30", today: "2026-12-23" })).toEqual([]);
  });

  it("stops at the end date", () => {
    const rule: RecurrenceRule = { type: "daily", endType: "date", endDate: "2026-12-21" };
    expect(dueOccurrences({ ...base, rule, lastDate: "2026-12-19", today: "2026-12-23" })).toEqual(["2026-12-20", "2026-12-21"]);
  });

  it("stops after the set number of times", () => {
    const rule: RecurrenceRule = { type: "daily", endType: "count", endCount: 3 };
    expect(dueOccurrences({ ...base, rule, existingCount: 2, lastDate: "2026-12-20", today: "2026-12-23" })).toEqual(["2026-12-21"]);
    expect(dueOccurrences({ ...base, rule, existingCount: 3, lastDate: "2026-12-20", today: "2026-12-23" })).toEqual([]);
  });
});

// An in-memory "database" that enforces the same unique rule as migration_008.
function memoryRepo(rows: SeriesRow[], opts: { failTitle?: string } = {}) {
  const tasks = [...rows];
  const keys = new Set<string>();
  const subtasks: { task_id: string; title: string }[] = [{ task_id: rows[0]?.id, title: "בדיקה" }];
  let n = 0;
  const repo: RecurringRepo = {
    async loadSeriesRows() { return tasks.map(t => ({ ...t })); },
    async insertTask(row) {
      if (opts.failTitle && row.title === opts.failTitle) throw new Error("db down");
      const key = `${row.recurrence_parent_id}|${row.occurrence_date}`;
      if (keys.has(key)) return "duplicate";
      keys.add(key);
      const id = `new-${++n}`;
      tasks.push({ ...(row as any), id, created_at: new Date().toISOString() });
      return { id };
    },
    async copySubtasks(from, to) {
      subtasks.filter(s => s.task_id === from).forEach(s => subtasks.push({ task_id: to, title: s.title }));
    },
  };
  return { repo, tasks, subtasks };
}

function seriesRoot(over: Partial<SeriesRow> = {}): SeriesRow {
  return {
    id: "root-1", recurrence_parent_id: null, is_recurring: true, recurrence_type: "daily",
    recurrence_interval: 1, recurrence_days: [], recurrence_end_type: "never", recurrence_end_date: null,
    recurrence_end_count: null, due_date: "2026-12-20", occurrence_date: null, created_at: "2026-12-20T08:00:00Z",
    customer_id: "c1", project_id: null, assigned_user_id: "u1", title: "דוח יומי", description: null,
    priority: "medium", notes: null, notify_client_on_complete: false, created_by: "u1", ...over,
  };
}

describe("daily job", () => {
  it("creates missed days once; running again creates nothing", async () => {
    const { repo, tasks, subtasks } = memoryRepo([seriesRoot()]);
    const first = await runRecurringTasks(repo, "2026-12-23");
    expect(first.created).toBe(3);
    expect(tasks.filter(t => t.recurrence_parent_id === "root-1").map(t => t.due_date)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
    expect(subtasks.filter(s => s.task_id.startsWith("new-"))).toHaveLength(3);

    const second = await runRecurringTasks(repo, "2026-12-23");
    expect(second.created).toBe(0);
    expect(tasks).toHaveLength(4);
  });

  it("two runs at the same moment still create each day once", async () => {
    const { repo, tasks } = memoryRepo([seriesRoot({ due_date: "2026-12-22" })]);
    const [a, b] = await Promise.all([runRecurringTasks(repo, "2026-12-23"), runRecurringTasks(repo, "2026-12-23")]);
    expect(a.created + b.created).toBe(1);
    expect(a.skipped + b.skipped).toBe(1);
    expect(tasks).toHaveLength(2);
  });

  it("one failing series does not stop the others", async () => {
    const { repo } = memoryRepo([
      seriesRoot({ id: "bad", title: "תקלה", due_date: "2026-12-22" }),
      seriesRoot({ id: "good", due_date: "2026-12-22" }),
    ], { failTitle: "תקלה" });
    const r = await runRecurringTasks(repo, "2026-12-23");
    expect(r.failed).toBe(1);
    expect(r.created).toBe(1);
    expect(r.failures[0].seriesId).toBe("bad");
  });

  it("follows the newest task's settings; turning recurrence off stops the series", async () => {
    const child = seriesRoot({ id: "c-1", recurrence_parent_id: "root-1", due_date: "2026-12-22", occurrence_date: "2026-12-22", is_recurring: false });
    const { repo } = memoryRepo([seriesRoot({ due_date: "2026-12-21" }), child]);
    const r = await runRecurringTasks(repo, "2026-12-23");
    expect(r.series).toBe(0);
    expect(r.created).toBe(0);
  });
});

describe("recurrence input from the browser", () => {
  it("accepts a valid rule", () => {
    expect(validateRecurrenceInput({ is_recurring: true, recurrence_type: "weekly", recurrence_interval: 2, recurrence_days: ["sun", "tue"], recurrence_end_type: "never" })).toBeNull();
  });
  it("rejects bad values", () => {
    expect(validateRecurrenceInput({ recurrence_type: "hourly" })).not.toBeNull();
    expect(validateRecurrenceInput({ recurrence_interval: 0 })).not.toBeNull();
    expect(validateRecurrenceInput({ recurrence_days: ["xyz"] })).not.toBeNull();
    expect(validateRecurrenceInput({ recurrence_month_day: 32 })).not.toBeNull();
    expect(validateRecurrenceInput({ recurrence_end_date: "2026-02-30" })).not.toBeNull();
    expect(validateRecurrenceInput({ is_recurring: true, recurrence_type: "daily", recurrence_end_type: "count" })).not.toBeNull();
  });
});

describe("cron route refuses calls without the secret", () => {
  beforeEach(() => { vi.resetModules(); });

  it("401 without or with a wrong secret, and never touches the database", async () => {
    vi.doMock("@/lib/supabase/admin", () => ({ adminClient: () => { throw new Error("database must not be reached"); } }));
    vi.doMock("@/lib/errors", () => ({ logError: vi.fn() }));
    process.env.CRON_SECRET = "a-long-enough-test-secret-123";
    const { GET } = await import("@/app/api/cron/recurring-tasks/route");
    const call = (auth?: string) => GET(new Request("http://x/api/cron/recurring-tasks", { headers: auth ? { authorization: auth } : {} }) as any);
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-secret-wrong-secret")).status).toBe(401);
  });
});
