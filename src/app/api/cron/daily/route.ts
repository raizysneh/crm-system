import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cronAuth";
import { recurringTasksJob, monthlyReportsJob } from "@/lib/cronJobs";
import { israelDateString } from "@/lib/utils";

export const maxDuration = 60;

// The nightly job (vercel.json: 00:00 UTC = 02:00 / 03:00 Israel time).
// Each part runs on its own: a failure in one never stops the other.
//  1. today's recurring tasks (catching up missed days);
//  2. last month's hours reports, for clients that have hours and no report yet.
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });
  }
  const db = adminClient();
  const today = israelDateString();
  const tasks = await recurringTasksJob(db, today);
  const reports = await monthlyReportsJob(db, today);
  return NextResponse.json({ date: today, tasks, reports }, { status: tasks.ok && reports.ok ? 200 : 500 });
}
