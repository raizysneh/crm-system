import { NextRequest, NextResponse } from "next/server";
import { apiError, dbError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser } from "@/lib/supabase/authServer";
import { isMonthString } from "@/lib/pdf/monthlyReport";
import { israelDateString } from "@/lib/utils";
import { findClientCustomerId, generateMonthlyReport, signedReportUrl } from "@/lib/monthlyReportsServer";

const SOURCE = "api/reports/monthly";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECT = "id, customer_id, month, status, client_visible, total_seconds, entry_count, generated_by, generated_at, approved_at, customer:customers(company_name)";

const forbidden = () => NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
const bad = (msg: string) => NextResponse.json({ error: msg }, { status: 400 });

// GET               → list (admin: all, filter ?month=; client: own approved + visible)
// GET ?id=&download → a 5-minute signed link to the PDF
export async function GET(req: NextRequest) {
  let userId: string | null = null;
  try {
    const user = await getAuthedUser(req);
    if (!user) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    userId = user.id;
    if (user.role !== "admin" && user.role !== "client") return forbidden();

    const db = adminClient(user.id);
    const sp = new URL(req.url).searchParams;
    const id = sp.get("id");
    const month = sp.get("month");
    if (id && !UUID.test(id)) return bad("מזהה לא תקין");
    if (month && !isMonthString(month)) return bad("חודש לא תקין");

    // Which customer may a client see?
    let ownCustomer: string | null = null;
    if (user.role === "client") {
      ownCustomer = await findClientCustomerId(db, user.id);
      if (!ownCustomer) return NextResponse.json({ data: [] });
    }

    if (id) {
      const { data: r } = await db.from("monthly_reports").select("id, customer_id, month, status, client_visible, storage_path").eq("id", id).maybeSingle();
      if (!r) return NextResponse.json({ error: "הדוח לא נמצא" }, { status: 404 });
      if (user.role === "client" && (r.customer_id !== ownCustomer || r.status !== "approved" || !r.client_visible)) {
        return NextResponse.json({ error: "הדוח לא נמצא" }, { status: 404 });
      }
      const url = await signedReportUrl(db, r.storage_path, `hours-report-${r.month}.pdf`);
      return NextResponse.json({ url });
    }

    let q = db.from("monthly_reports").select(SELECT).order("month", { ascending: false }).limit(500);
    if (month) q = q.eq("month", month);
    if (user.role === "client") q = q.eq("customer_id", ownCustomer!).eq("status", "approved").eq("client_visible", true);
    const { data, error } = await q;
    if (error) return await dbError(error, SOURCE, 400, user.id);
    return NextResponse.json({ data });
  } catch (e) {
    return await apiError(e, SOURCE, userId);
  }
}

// POST { customer_id, month } → generate (or regenerate) a report. Admin only.
export async function POST(req: NextRequest) {
  let userId: string | null = null;
  try {
    const user = await getAuthedUser(req);
    if (!user) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    userId = user.id;
    if (user.role !== "admin") return forbidden();

    const body = await req.json().catch(() => null);
    const customerId = body?.customer_id, month = body?.month;
    if (typeof customerId !== "string" || !UUID.test(customerId)) return bad("יש לבחור לקוח");
    if (!isMonthString(month)) return bad("יש לבחור חודש");
    if (month > israelDateString().slice(0, 7)) return bad("אי אפשר להפיק דוח לחודש עתידי");

    const db = adminClient(user.id);
    const { data: exists } = await db.from("customers").select("id").eq("id", customerId).maybeSingle();
    if (!exists) return NextResponse.json({ error: "הלקוח לא נמצא" }, { status: 404 });

    const row = await generateMonthlyReport(db, { customerId, month, actorId: user.id });
    return NextResponse.json({ data: row });
  } catch (e) {
    return await apiError(e, SOURCE, userId);
  }
}

// PATCH { id, status?: "draft"|"approved", client_visible?: boolean } → admin only.
export async function PATCH(req: NextRequest) {
  let userId: string | null = null;
  try {
    const user = await getAuthedUser(req);
    if (!user) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    userId = user.id;
    if (user.role !== "admin") return forbidden();

    const body = await req.json().catch(() => null);
    const id = body?.id;
    if (typeof id !== "string" || !UUID.test(id)) return bad("מזהה לא תקין");
    const hasStatus = body && "status" in body, hasVisible = body && "client_visible" in body;
    if (!hasStatus && !hasVisible) return bad("אין מה לעדכן");
    if (hasStatus && body.status !== "draft" && body.status !== "approved") return bad("סטטוס לא תקין");
    if (hasVisible && typeof body.client_visible !== "boolean") return bad("ערך לא תקין");

    const db = adminClient(user.id);
    const { data: cur } = await db.from("monthly_reports").select("status").eq("id", id).maybeSingle();
    if (!cur) return NextResponse.json({ error: "הדוח לא נמצא" }, { status: 404 });

    const status = hasStatus ? body.status : cur.status;
    const now = new Date().toISOString();
    const update: Record<string, unknown> = { updated_at: now };
    if (hasStatus) {
      update.status = status;
      update.approved_by = status === "approved" ? user.id : null;
      update.approved_at = status === "approved" ? now : null;
    }
    if (status === "draft") update.client_visible = false;          // a draft is never visible
    else if (hasVisible) update.client_visible = body.client_visible;
    if (hasVisible && body.client_visible && status !== "approved") return bad("יש לאשר את הדוח לפני שמציגים אותו ללקוח");

    const { data, error } = await db.from("monthly_reports").update(update).eq("id", id).select(SELECT).single();
    if (error) return await dbError(error, SOURCE, 400, user.id);
    return NextResponse.json({ data });
  } catch (e) {
    return await apiError(e, SOURCE, userId);
  }
}
