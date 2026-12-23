import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import {
  buildMonthlyPdf, monthRangeISO, previousMonth, totalSeconds, ReportEntry,
} from "@/lib/pdf/monthlyReport";

type DB = ReturnType<typeof adminClient>;

export const REPORTS_BUCKET = "reports";
const PAGE = 1000;

export interface MonthlyReportRow {
  id: string;
  customer_id: string;
  month: string;
  status: "draft" | "approved";
  client_visible: boolean;
  total_seconds: number;
  entry_count: number;
  storage_path: string;
  generated_by: string | null;
  generated_at: string;
  approved_by: string | null;
  approved_at: string | null;
}

/** The customer a client user belongs to: users.customer_id if set, else the same e-mail (as the portal does). */
export async function findClientCustomerId(db: DB, userId: string): Promise<string | null> {
  const { data: user } = await db.from("users").select("*").eq("id", userId).single();
  if (!user || user.role !== "client") return null;
  const direct = (user as { customer_id?: string | null }).customer_id;
  if (direct) return direct;
  if (!user.email) return null;
  const { data } = await db.from("customers").select("id").ilike("email", user.email).limit(1).maybeSingle();
  return data?.id ?? null;
}

/** The month's time entries for one client: the same filter as the reports screen. */
export async function fetchReportEntries(db: DB, customerId: string, month: string): Promise<ReportEntry[]> {
  const { fromISO, toISO } = monthRangeISO(month);
  const out: ReportEntry[] = [];
  for (let page = 0; ; page++) {
    const { data, error } = await db
      .from("time_entries")
      .select("start_time, duration, notes, task:tasks(title), user:users!user_id(full_name)")
      .eq("customer_id", customerId)
      .gte("start_time", fromISO)
      .lte("start_time", toISO)
      .order("start_time", { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    for (const e of data ?? []) {
      const task = e.task as { title?: string } | { title?: string }[] | null;
      const user = e.user as { full_name?: string } | { full_name?: string }[] | null;
      out.push({
        start_time: e.start_time,
        duration: e.duration,
        notes: e.notes,
        task_title: (Array.isArray(task) ? task[0]?.title : task?.title) ?? null,
        user_name: (Array.isArray(user) ? user[0]?.full_name : user?.full_name) ?? null,
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * Builds the PDF, stores it in the private bucket and saves the row.
 * Generating again replaces the file and returns the report to draft
 * (and hides it from the client) so the admin approves the new numbers.
 */
export async function generateMonthlyReport(db: DB, opts: { customerId: string; month: string; actorId: string | null }): Promise<MonthlyReportRow> {
  const [{ data: customer, error: cErr }, { data: settings }] = await Promise.all([
    db.from("customers").select("id, company_name").eq("id", opts.customerId).single(),
    db.from("system_settings").select("business_name").limit(1).maybeSingle(),
  ]);
  if (cErr || !customer) throw new Error("customer not found");

  const entries = await fetchReportEntries(db, opts.customerId, opts.month);
  const pdf = buildMonthlyPdf({
    businessName: settings?.business_name || "",
    customerName: customer.company_name || "",
    month: opts.month,
    entries,
    generatedAt: new Date(),
  });

  const path = `${opts.customerId}/${opts.month}.pdf`;
  const { error: upErr } = await db.storage.from(REPORTS_BUCKET).upload(path, pdf, {
    contentType: "application/pdf", upsert: true, cacheControl: "0",
  });
  if (upErr) throw upErr;

  const now = new Date().toISOString();
  const { data: row, error } = await db.from("monthly_reports").upsert({
    customer_id: opts.customerId,
    month: opts.month,
    status: "draft",
    client_visible: false,
    total_seconds: totalSeconds(entries),
    entry_count: entries.length,
    storage_path: path,
    generated_by: opts.actorId,
    generated_at: now,
    approved_by: null,
    approved_at: null,
    updated_at: now,
  }, { onConflict: "customer_id,month" }).select().single();
  if (error) throw error;
  return row as MonthlyReportRow;
}

export async function signedReportUrl(db: DB, path: string, downloadName: string): Promise<string> {
  const { data, error } = await db.storage.from(REPORTS_BUCKET).createSignedUrl(path, 300, { download: downloadName });
  if (error || !data?.signedUrl) throw error ?? new Error("no signed url");
  return data.signedUrl;
}

/**
 * Monthly job: for last month, a draft report for every active client that has
 * hours and no report yet. Runs every day, so a missed day is caught up later,
 * and a client that already has a report is never generated twice.
 */
export async function runMonthlyReportsJob(db: DB, today: string) {
  const month = previousMonth(today);
  const { fromISO, toISO } = monthRangeISO(month);

  const withHours = new Set<string>();
  for (let page = 0; ; page++) {
    const { data, error } = await db.from("time_entries")
      .select("customer_id")
      .not("customer_id", "is", null)
      .gte("start_time", fromISO).lte("start_time", toISO)
      .order("id")
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    (data ?? []).forEach(r => r.customer_id && withHours.add(r.customer_id));
    if (!data || data.length < PAGE) break;
  }

  const result = { month, created: 0, failed: 0, existing: 0, failures: [] as { customerId: string; error: string }[] };
  if (!withHours.size) return result;

  const [{ data: active, error: aErr }, { data: existing, error: eErr }] = await Promise.all([
    db.from("customers").select("id").eq("status", "active").in("id", [...withHours]),
    db.from("monthly_reports").select("customer_id").eq("month", month),
  ]);
  if (aErr) throw aErr;
  if (eErr) throw eErr;
  const done = new Set((existing ?? []).map(r => r.customer_id));

  for (const c of active ?? []) {
    if (done.has(c.id)) { result.existing++; continue; }
    try {
      await generateMonthlyReport(db, { customerId: c.id, month, actorId: null });
      result.created++;
    } catch (e) {
      result.failed++;
      result.failures.push({ customerId: c.id, error: e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e) });
    }
  }
  return result;
}
