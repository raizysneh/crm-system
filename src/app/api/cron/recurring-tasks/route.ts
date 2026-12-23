import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cronAuth";
import { recurringTasksJob } from "@/lib/cronJobs";

export const maxDuration = 60;

// Recurring tasks only (the daily job at /api/cron/daily runs this too).
// CRON_SECRET only. A second run on the same day creates nothing.
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });
  }
  const result = await recurringTasksJob(adminClient());
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
