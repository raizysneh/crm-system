import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cronAuth";
import { logError } from "@/lib/errors";
import { israelDateString } from "@/lib/utils";
import { runRecurringTasks, RecurringRepo, SeriesRow } from "@/lib/recurringJob";

export const maxDuration = 60;

const SOURCE = "cron/recurring-tasks";

// Runs once a day before dawn, Israel time (see vercel.json). Creates the day's
// recurring tasks, catching up on up to 7 missed days. The unique index from
// migration_008 makes a second run on the same day create nothing.
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });
  }
  const db = adminClient();
  try {
    const today = israelDateString();
    const result = await runRecurringTasks(supabaseRepo(db), today);

    // One summary row per run in the audit log (who: system).
    const severity = result.failed > 0 ? "error" : result.failures.length ? "warning" : "info";
    const { error: logErr } = await db.from("audit_logs").insert({
      action: "cron_run",
      entity_type: "system",
      severity,
      source: SOURCE,
      message: `משימות חוזרות ${today}: נוצרו ${result.created}, נכשלו ${result.failed}, כבר קיימות ${result.skipped}`,
      new_value: { date: today, series: result.series, created: result.created, failed: result.failed, skipped: result.skipped },
    });
    if (logErr) console.warn("[cron] run summary not logged:", logErr.message);

    if (result.failures.length) {
      await logError({
        source: SOURCE,
        error: new Error(result.failures.slice(0, 5).map(f => `${f.seriesId}${f.date ? " " + f.date : ""}: ${f.error}`).join(" | ")),
        severity: result.failed > 0 ? "error" : "warning",
        context: { failed: result.failed, created: result.created },
      });
    }

    return NextResponse.json({ ok: true, date: today, ...result, failures: result.failures.length });
  } catch (e) {
    await logError({ source: SOURCE, error: e, severity: "critical" });
    return NextResponse.json({ error: "הריצה נכשלה" }, { status: 500 });
  }
}

function supabaseRepo(db: ReturnType<typeof adminClient>): RecurringRepo {
  return {
    async loadSeriesRows() {
      const { data, error } = await db
        .from("tasks")
        .select("*")
        .or("is_recurring.eq.true,recurrence_parent_id.not.is.null");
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
