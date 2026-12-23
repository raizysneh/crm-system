import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { logError } from "@/lib/errors";
import { israelDateString } from "@/lib/utils";
import { runRecurringTasks, RecurringRepo, SeriesRow } from "@/lib/recurringJob";
import { runMonthlyReportsJob } from "@/lib/monthlyReportsServer";

type DB = ReturnType<typeof adminClient>;

/** One summary row per job run in the audit log (who: system). Never throws. */
async function logRun(db: DB, source: string, severity: "info" | "warning" | "error", message: string, details: Record<string, unknown>) {
  const { error } = await db.from("audit_logs").insert({
    action: "cron_run", entity_type: "system", severity, source, message, new_value: details,
  });
  if (error) console.warn("[cron] run summary not logged:", error.message);
}

// ── Recurring tasks ───────────────────────────────────────────────────────

function supabaseRepo(db: DB): RecurringRepo {
  return {
    async loadSeriesRows() {
      const { data, error } = await db.from("tasks").select("*").or("is_recurring.eq.true,recurrence_parent_id.not.is.null");
      if (error) throw error;
      return (data ?? []) as SeriesRow[];
    },
    async insertTask(row) {
      const { data, error } = await db.from("tasks").insert(row).select("id").single();
      if (error) {
        if (error.code === "23505") return "duplicate";
        throw error;
      }
      return { id: data.id as string };
    },
    async copySubtasks(fromTaskId, toTaskId) {
      const { data, error } = await db.from("subtasks").select("title, sort_order").eq("task_id", fromTaskId).order("sort_order");
      if (error) throw error;
      if (!data?.length) return;
      const { error: insErr } = await db.from("subtasks").insert(
        data.map(s => ({ task_id: toTaskId, title: s.title, completed: false, sort_order: s.sort_order })),
      );
      if (insErr) throw insErr;
    },
  };
}

export async function recurringTasksJob(db: DB, today = israelDateString()) {
  const source = "cron/recurring-tasks";
  try {
    const r = await runRecurringTasks(supabaseRepo(db), today);
    await logRun(db, source, r.failed ? "error" : r.failures.length ? "warning" : "info",
      `משימות חוזרות ${today}: נוצרו ${r.created}, נכשלו ${r.failed}, כבר קיימות ${r.skipped}`,
      { date: today, series: r.series, created: r.created, failed: r.failed, skipped: r.skipped });
    if (r.failures.length) {
      await logError({
        source, severity: r.failed ? "error" : "warning",
        error: new Error(r.failures.slice(0, 5).map(f => `${f.seriesId}${f.date ? " " + f.date : ""}: ${f.error}`).join(" | ")),
        context: { failed: r.failed, created: r.created },
      });
    }
    return { ok: true, date: today, series: r.series, created: r.created, failed: r.failed, skipped: r.skipped };
  } catch (e) {
    await logError({ source, error: e, severity: "critical" });
    return { ok: false };
  }
}

// ── Monthly reports ───────────────────────────────────────────────────────

export async function monthlyReportsJob(db: DB, today = israelDateString()) {
  const source = "cron/monthly-reports";
  try {
    const r = await runMonthlyReportsJob(db, today);
    // Log only days that did something, so the log is not filled with empty runs.
    if (r.created || r.failed) {
      await logRun(db, source, r.failed ? "error" : "info",
        `דוחות שעות ל-${r.month}: הופקו ${r.created}, נכשלו ${r.failed}`,
        { month: r.month, created: r.created, failed: r.failed, existing: r.existing });
    }
    if (r.created) {
      const { data: admins } = await db.from("users").select("id").eq("role", "admin").eq("status", "active");
      if (admins?.length) {
        await db.from("notifications").insert(admins.map(a => ({
          user_id: a.id, type: "system", is_read: false, link: "/documents",
          title: "דוחות שעות חודשיים מוכנים לאישור",
          message: `הופקו ${r.created} דוחות שעות לחודש ${r.month}. הם ממתינים לאישורך ולא נשלחו ללקוחות.`,
        })));
      }
    }
    if (r.failures.length) {
      await logError({
        source, severity: "error",
        error: new Error(r.failures.slice(0, 5).map(f => `${f.customerId}: ${f.error}`).join(" | ")),
        context: { failed: r.failed, created: r.created },
      });
    }
    return { ok: true, month: r.month, created: r.created, failed: r.failed, existing: r.existing };
  } catch (e) {
    await logError({ source, error: e, severity: "critical" });
    return { ok: false };
  }
}
