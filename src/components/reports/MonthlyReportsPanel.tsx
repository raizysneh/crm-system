"use client";

import { useEffect, useState } from "react";
import { FileText, Download, RefreshCw, CheckCircle2, Undo2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, authHeader } from "@/lib/supabase/client";
import { userMessage } from "@/lib/errorText";
import { formatDurationSeconds, israelDateString } from "@/lib/utils";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface ReportRow {
  id: string;
  customer_id: string;
  month: string;
  status: "draft" | "approved";
  client_visible: boolean;
  total_seconds: number;
  entry_count: number;
  generated_by: string | null;
  generated_at: string;
  customer?: { company_name: string } | null;
}

const MONTHS_HE = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const monthLabel = (m: string) => { const [y, mm] = m.split("-").map(Number); return `${MONTHS_HE[mm - 1]} ${y}`; };

/** The last `n` months up to the current one, newest first (YYYY-MM). */
function recentMonths(n = 13): string[] {
  const [y, m] = israelDateString().split("-").map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
}

async function api(method: string, body?: unknown, query = "") {
  const res = await fetch(`/api/reports/monthly${query}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(await authHeader()) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "הפעולה נכשלה");
  return json;
}

export async function openMonthlyReport(id: string) {
  // Open the tab first (browsers block pop-ups opened after an await), then point it at the signed link.
  const win = window.open("about:blank", "_blank");
  try {
    const { url } = await api("GET", undefined, `?id=${id}`);
    if (win) win.location.href = url; else window.location.href = url;
  } catch (e) {
    win?.close();
    toast.error(userMessage(e, "לא ניתן לפתוח את הדוח"));
  }
}

/** Admin: generate, approve and share monthly hours reports. */
export default function MonthlyReportsPanel() {
  const months = recentMonths();
  const [month, setMonth] = useState(months[1]);           // last month by default
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [customers, setCustomers] = useState<{ id: string; company_name: string }[]>([]);
  const [newCustomer, setNewCustomer] = useState("");

  // Loading is switched on by whoever changes the month (see the month picker).
  const load = async (m = month) => {
    try {
      const { data } = await api("GET", undefined, `?month=${m}`);
      setRows(data || []);
    } catch (e) {
      toast.error(userMessage(e, "טעינת הדוחות נכשלה"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let live = true;
    api("GET", undefined, `?month=${month}`)
      .then(({ data }) => { if (live) setRows(data || []); })
      .catch(e => toast.error(userMessage(e, "טעינת הדוחות נכשלה")))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [month]);
  useEffect(() => {
    supabase.from("customers").select("id, company_name").eq("status", "active").order("company_name")
      .then(({ data }) => setCustomers(data || []));
  }, []);

  const replaceRow = (r: ReportRow) => setRows(prev => prev.map(x => (x.id === r.id ? { ...x, ...r } : x)));

  const generate = async (customerId: string) => {
    setBusy(customerId);
    try {
      await api("POST", { customer_id: customerId, month });
      toast.success("הדוח הופק כטיוטה. הוא לא נשלח ללקוח.");
      setNewCustomer("");
      await load();
    } catch (e) {
      toast.error(userMessage(e, "הפקת הדוח נכשלה"));
    } finally {
      setBusy(null);
    }
  };

  const update = async (r: ReportRow, patch: Partial<Pick<ReportRow, "status" | "client_visible">>) => {
    setBusy(r.id);
    try {
      const { data } = await api("PATCH", { id: r.id, ...patch });
      replaceRow(data);
    } catch (e) {
      toast.error(userMessage(e, "העדכון נכשל"));
    } finally {
      setBusy(null);
    }
  };

  const missing = customers.filter(c => !rows.some(r => r.customer_id === c.id));

  return (
    <Card>
      <CardContent className="p-5 space-y-4">
        <div className="flex items-center gap-3 flex-wrap">
          <h3 className="font-bold text-[#24302A] flex items-center gap-2">
            <FileText className="h-5 w-5 text-[#4F7A5F]" /> דוחות שעות חודשיים
          </h3>
          <span className="text-xs text-[#6B7268]">מופקים אוטומטית ב-1 בכל חודש. ללקוח מוצג רק דוח שאישרת וסימנת.</span>
          <Select value={month} onValueChange={m => { setLoading(true); setMonth(m); }}>
            <SelectTrigger className="w-40 mr-auto"><SelectValue /></SelectTrigger>
            <SelectContent>
              {months.map(m => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {/* Generate one by hand */}
        <div className="flex items-center gap-2 flex-wrap bg-[#F5F5F0] rounded-lg p-3">
          <span className="text-sm text-[#3A433C]">הפקת דוח ל{monthLabel(month)}:</span>
          <Select value={newCustomer || "none"} onValueChange={v => setNewCustomer(v === "none" ? "" : v)}>
            <SelectTrigger className="w-56 bg-white"><SelectValue placeholder="בחירת לקוח" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">בחירת לקוח</SelectItem>
              {missing.map(c => <SelectItem key={c.id} value={c.id}>{c.company_name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button size="sm" disabled={!newCustomer || !!busy} onClick={() => generate(newCustomer)}>
            {busy === newCustomer && newCustomer ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} הפק PDF
          </Button>
        </div>

        {loading ? (
          <div className="space-y-2">{[1, 2, 3].map(i => <div key={i} className="h-12 bg-gray-100 rounded-lg animate-pulse" />)}</div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-[#9A9F94] text-center py-6">אין דוחות ל{monthLabel(month)}</p>
        ) : (
          <div className="divide-y divide-[#EFECE4] border border-[#EFECE4] rounded-lg">
            {rows.map(r => (
              <div key={r.id} className="flex items-center gap-3 px-4 py-3 flex-wrap">
                <div className="flex-1 min-w-[160px]">
                  <p className="font-medium text-[#24302A]">{r.customer?.company_name || "לקוח"}</p>
                  <p className="text-xs text-[#9A9F94]">
                    {r.entry_count} רישומים · הופק {new Date(r.generated_at).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })}
                    {r.generated_by ? "" : " (אוטומטית)"}
                  </p>
                </div>
                <span className="font-mono text-sm font-bold text-[#4F7A5F]" dir="ltr">{formatDurationSeconds(r.total_seconds)}</span>
                <span className={cn("text-xs px-2 py-0.5 rounded-full font-medium",
                  r.status === "approved" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700")}>
                  {r.status === "approved" ? "מאושר" : "טיוטה"}
                </span>
                <label className={cn("flex items-center gap-1.5 text-xs", r.status !== "approved" && "opacity-50")}
                  title={r.status !== "approved" ? "יש לאשר את הדוח קודם" : ""}>
                  <input type="checkbox" checked={r.client_visible} disabled={r.status !== "approved" || busy === r.id}
                    onChange={e => update(r, { client_visible: e.target.checked })} />
                  הלקוח רואה בפורטל
                </label>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" onClick={() => openMonthlyReport(r.id)} title="צפייה / הורדה">
                    <Download className="h-4 w-4" />
                  </Button>
                  {r.status === "draft" ? (
                    <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => update(r, { status: "approved" })}>
                      <CheckCircle2 className="h-4 w-4 text-green-600" /> אישור
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => update(r, { status: "draft" })} title="מחזיר לטיוטה ומסתיר מהלקוח">
                      <Undo2 className="h-4 w-4" /> ביטול אישור
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={!!busy} title="הפקה מחדש עם הנתונים העדכניים (חוזר לטיוטה)"
                    onClick={() => { if (confirm("להפיק מחדש? הדוח יחזור לטיוטה ויוסתר מהלקוח עד לאישור.")) generate(r.customer_id); }}>
                    {busy === r.customer_id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
