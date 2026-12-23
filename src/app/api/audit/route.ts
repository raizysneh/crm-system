import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser } from "@/lib/supabase/authServer";
import { apiError, dbError } from "@/lib/errors";
import { israelDayEndISO, israelDayStartISO } from "@/lib/utils";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ENTITY_TYPES = new Set(["task", "project", "customer", "user", "time_entry", "attendance", "document", "meeting", "chat_message", "monthly_report", "system"]);
const ACTIONS = new Set(["create", "insert", "update", "delete", "error", "cron_run"]);
const SEVERITIES = new Set(["info", "warning", "error", "critical"]);

// GET /api/audit?page=1&limit=50&user_id=&entity_type=&action=&severity=&from=&to=
// Admin only. The log is written by the database and the server; there is
// deliberately no way to add, edit or delete entries through the API.
export async function GET(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role !== "admin") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const sp = new URL(req.url).searchParams;
    const page  = Math.max(1, Math.min(10_000, parseInt(sp.get("page") || "1", 10) || 1));
    const limit = Math.max(1, Math.min(200, parseInt(sp.get("limit") || "50", 10) || 50));
    const userId     = sp.get("user_id") || "";
    const entityType = sp.get("entity_type") || "";
    const action     = sp.get("action") || "";
    const severity   = sp.get("severity") || "";
    const from       = sp.get("from") || "";
    const to         = sp.get("to") || "";

    if ((userId && !UUID.test(userId)) || (entityType && !ENTITY_TYPES.has(entityType)) ||
        (action && !ACTIONS.has(action)) || (severity && !SEVERITIES.has(severity)) ||
        (from && !DATE.test(from)) || (to && !DATE.test(to))) {
      return NextResponse.json({ error: "סינון לא תקין" }, { status: 400 });
    }

    let q = adminClient()
      .from("audit_logs")
      .select("*, user:users(id, full_name, email)", { count: "exact" })
      .order("created_at", { ascending: false })
      .range((page - 1) * limit, page * limit - 1);

    if (userId)     q = q.eq("user_id", userId);
    if (entityType) q = q.eq("entity_type", entityType);
    if (action)     q = action === "create" ? q.in("action", ["create", "insert"]) : q.eq("action", action);
    if (severity)   q = q.eq("severity", severity);
    if (from)       q = q.gte("created_at", israelDayStartISO(from));
    if (to)         q = q.lte("created_at", israelDayEndISO(to));

    const { data, error, count } = await q;
    if (error) return dbError(error, "api/audit", 500);
    return NextResponse.json({ data, total: count || 0, page, limit });
  } catch (e) {
    return apiError(e, "api/audit");
  }
}
