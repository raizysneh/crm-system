"use client";

import { useState, useEffect } from "react";
import { History, Search, Filter, ChevronRight, ChevronLeft, User, RefreshCw } from "lucide-react";
import Header from "@/components/layout/Header";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { supabase, authHeader } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

interface AuditEntry {
  id: string;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  old_value?: any;
  new_value?: any;
  severity?: "info" | "warning" | "error" | "critical";
  source?: string | null;
  message?: string | null;
  created_at: string;
  user?: { id: string; full_name: string; email: string };
}

const ACTION_LABELS: Record<string, string> = {
  create: "יצירה", update: "עדכון", delete: "מחיקה",
  login: "כניסה", logout: "יציאה", status_change: "שינוי סטטוס",
  assign: "הקצאה", complete: "השלמה", approve: "אישור", reject: "דחייה",
  error: "תקלה", cron_run: "ריצה מתוזמנת",
};

const SEVERITY_LABELS: Record<string, string> = {
  warning: "אזהרה", error: "תקלה", critical: "תקלה חמורה",
};
const SEVERITY_COLORS: Record<string, string> = {
  warning:  "bg-amber-100 text-amber-700",
  error:    "bg-red-100 text-red-700",
  critical: "bg-red-600 text-white",
};

// Column names -> Hebrew, for the before/after table.
const FIELD_LABELS: Record<string, string> = {
  title: "כותרת", name: "שם", company_name: "שם החברה", full_name: "שם מלא", contact_name: "איש קשר",
  email: "מייל", phone: "טלפון", status: "סטטוס", priority: "עדיפות", role: "תפקיד",
  description: "תיאור", notes: "הערות", due_date: "תאריך יעד", start_date: "תאריך התחלה",
  assigned_user_id: "אחראי", customer_id: "לקוח", project_id: "פרויקט", task_id: "משימה", user_id: "עובד",
  start_time: "התחלה", end_time: "סיום", duration: "משך (שניות)", monthly_hours: "שעות חודשיות",
  renewal_day: "יום חידוש", is_recurring: "חוזרת", pending_deletion: "ממתינה למחיקה",
  can_delete_tasks: "הרשאת מחיקה", two_factor_enabled: "אימות דו-שלבי",
  client_visible: "מוצג ללקוח", month: "חודש", total_seconds: "סה״כ שניות", occurrence_date: "יום המופע",
};

const entityTitle = (e: AuditEntry) => {
  const v = e.new_value || e.old_value || {};
  return v.title || v.name || v.company_name || v.full_name || "";
};

const ALL = "all";

const ENTITY_LABELS: Record<string, string> = {
  task: "משימה", project: "פרויקט", customer: "לקוח", user: "משתמש",
  time_entry: "שעות עבודה", attendance: "נוכחות", document: "מסמך", monthly_report: "דוח חודשי",
  meeting: "פגישה", chat_message: "הודעת צאט", system: "מערכת",
};

const ACTION_COLORS: Record<string, string> = {
  create:        "bg-green-100 text-green-700",
  update:        "bg-blue-100 text-blue-700",
  delete:        "bg-red-100 text-red-700",
  login:         "bg-gray-100 text-gray-600",
  logout:        "bg-gray-100 text-gray-600",
  status_change: "bg-yellow-100 text-yellow-700",
  assign:        "bg-purple-100 text-purple-700",
  complete:      "bg-emerald-100 text-emerald-700",
  approve:       "bg-teal-100 text-teal-700",
  reject:        "bg-orange-100 text-orange-700",
};

export default function AuditPage() {
  const { user } = useAuthStore();
  const router   = useRouter();
  const [entries, setEntries]   = useState<AuditEntry[]>([]);
  const [total, setTotal]       = useState(0);
  const [page, setPage]         = useState(1);
  const [loading, setLoading]   = useState(true);
  const [users, setUsers]       = useState<any[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);

  const [filters, setFilters] = useState({
    user_id:     ALL,
    entity_type: ALL,
    action:      ALL,
    from:        "",
    to:          "",
  });

  const LIMIT = 50;

  useEffect(() => {
    if (!user) return;
    if (user.role !== "admin") { router.push("/dashboard"); return; }
    supabase.from("users").select("id, full_name").then(({ data }) => setUsers(data || []));
  }, [user]);

  useEffect(() => {
    if (user?.role === "admin") load();
  }, [page, filters]);

  const load = async () => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
    if (filters.user_id !== ALL)     params.set("user_id",     filters.user_id);
    if (filters.entity_type !== ALL) params.set("entity_type", filters.entity_type);
    if (filters.action !== ALL)      params.set("action",      filters.action);
    if (filters.from)        params.set("from",        filters.from);
    if (filters.to)          params.set("to",          filters.to);

    try {
      const res  = await fetch(`/api/audit?${params}`, { headers: await authHeader() });
      const json = await res.json();
      if (!res.ok) toast.error(json.error || "טעינת היומן נכשלה");
      setEntries(json.data || []);
      setTotal(json.total || 0);
    } catch {
      toast.error("אין כרגע חיבור לשרת. נסו שוב בעוד רגע.");
    } finally {
      setLoading(false);
    }
  };

  const totalPages = Math.ceil(total / LIMIT);

  const renderDiff = (entry: AuditEntry) => {
    if (!entry.old_value && !entry.new_value) return null;
    const allKeys = new Set([
      ...Object.keys(entry.old_value || {}),
      ...Object.keys(entry.new_value || {}),
    ]);
    const changes: { key: string; old: any; new: any }[] = [];
    allKeys.forEach(k => {
      const o = entry.old_value?.[k];
      const n = entry.new_value?.[k];
      if (JSON.stringify(o) !== JSON.stringify(n)) changes.push({ key: k, old: o, new: n });
    });
    if (changes.length === 0) return null;
    return (
      <table className="text-xs w-full mt-2 border-collapse">
        <thead>
          <tr className="bg-[#F5F5F0]">
            <th className="text-right px-3 py-1.5 border border-[#E6E1D6] text-[#6B7268] font-medium w-1/3">שדה</th>
            <th className="text-right px-3 py-1.5 border border-[#E6E1D6] text-[#6B7268] font-medium w-1/3">לפני</th>
            <th className="text-right px-3 py-1.5 border border-[#E6E1D6] text-[#6B7268] font-medium w-1/3">אחרי</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(c => (
            <tr key={c.key}>
              <td className="px-3 py-1.5 border border-[#E6E1D6] font-medium text-[#3A433C]">{FIELD_LABELS[c.key] || c.key}</td>
              <td className="px-3 py-1.5 border border-[#E6E1D6] text-red-600 bg-red-50">
                {c.old === null || c.old === undefined ? "—" : String(c.old)}
              </td>
              <td className="px-3 py-1.5 border border-[#E6E1D6] text-green-700 bg-green-50">
                {c.new === null || c.new === undefined ? "—" : String(c.new)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  return (
    <div>
      <Header title="יומן פעולות" />
      <div className="p-6 space-y-4">

        {/* Filters */}
        <Card>
          <CardContent className="p-4">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <Select value={filters.user_id} onValueChange={v => { setFilters(f => ({ ...f, user_id: v })); setPage(1); }}>
                <SelectTrigger><SelectValue placeholder="כל המשתמשים" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>כל המשתמשים</SelectItem>
                  {users.map(u => <SelectItem key={u.id} value={u.id}>{u.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filters.entity_type} onValueChange={v => { setFilters(f => ({ ...f, entity_type: v })); setPage(1); }}>
                <SelectTrigger><SelectValue placeholder="כל הסוגים" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>כל הסוגים</SelectItem>
                  {Object.entries(ENTITY_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filters.action} onValueChange={v => { setFilters(f => ({ ...f, action: v })); setPage(1); }}>
                <SelectTrigger><SelectValue placeholder="כל הפעולות" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>כל הפעולות</SelectItem>
                  {["create", "update", "delete", "error", "cron_run"].map(k => <SelectItem key={k} value={k}>{ACTION_LABELS[k]}</SelectItem>)}
                </SelectContent>
              </Select>
              <Input type="date" value={filters.from}
                onChange={e => { setFilters(f => ({ ...f, from: e.target.value })); setPage(1); }}
                placeholder="מתאריך" />
              <Input type="date" value={filters.to}
                onChange={e => { setFilters(f => ({ ...f, to: e.target.value })); setPage(1); }}
                placeholder="עד תאריך" />
            </div>
          </CardContent>
        </Card>

        {/* Count + Refresh */}
        <div className="flex items-center justify-between">
          <p className="text-sm text-[#6B7268]">
            {loading ? "טוען..." : `${total.toLocaleString()} רשומות`}
          </p>
          <Button variant="outline" size="sm" onClick={() => load()}>
            <RefreshCw className="h-3.5 w-3.5" /> רענן
          </Button>
        </div>

        {/* Table */}
        {loading ? (
          <div className="space-y-2">
            {[1,2,3,4,5].map(i => <div key={i} className="h-14 bg-gray-100 rounded-xl animate-pulse" />)}
          </div>
        ) : entries.length === 0 ? (
          <Card>
            <CardContent className="text-center py-16 text-[#9A9F94]">
              <History className="h-14 w-14 mx-auto mb-3 opacity-20" />
              <p className="font-medium">אין רשומות ביומן</p>
              <p className="text-sm mt-1">פעולות במערכת יופיעו כאן</p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-1.5">
            {entries.map(entry => (
              <Card key={entry.id} className="overflow-hidden hover:shadow-sm transition-shadow">
                <div
                  className="p-4 flex items-center gap-4 cursor-pointer"
                  onClick={() => setExpanded(expanded === entry.id ? null : entry.id)}
                >
                  {/* User avatar */}
                  <div className="w-9 h-9 rounded-full bg-[#EFECE4] flex items-center justify-center text-sm font-bold text-[#6B7268] shrink-0">
                    {entry.user?.full_name?.charAt(0) || "?"}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm text-[#24302A]">
                        {entry.user?.full_name || "מערכת"}
                      </span>
                      <span className={cn(
                        "text-xs px-2 py-0.5 rounded-full font-medium",
                        ACTION_COLORS[entry.action] || "bg-gray-100 text-gray-600"
                      )}>
                        {ACTION_LABELS[entry.action] || entry.action}
                      </span>
                      <span className="text-xs text-[#6B7268]">
                        {ENTITY_LABELS[entry.entity_type] || entry.entity_type}
                      </span>
                      {entry.severity && SEVERITY_LABELS[entry.severity] && (
                        <span className={cn("text-xs px-2 py-0.5 rounded-full font-medium", SEVERITY_COLORS[entry.severity])}>
                          {SEVERITY_LABELS[entry.severity]}
                        </span>
                      )}
                      {entry.source && entry.action !== "create" && entry.action !== "update" && entry.action !== "delete" && (
                        <span className="text-xs text-[#9A9F94] font-mono" dir="ltr">{entry.source}</span>
                      )}
                      {entry.entity_id && (
                        <span className="text-xs text-[#9A9F94] font-mono">
                          #{entry.entity_id.slice(0, 8)}
                        </span>
                      )}
                    </div>
                    {entry.message ? (
                      <p className="text-xs text-[#6B7268] mt-0.5 truncate">{entry.message}</p>
                    ) : entityTitle(entry) ? (
                      <p className="text-xs text-[#6B7268] mt-0.5 truncate">{entityTitle(entry)}</p>
                    ) : null}
                  </div>

                  <div className="text-left shrink-0">
                    <p className="text-xs text-[#9A9F94]">
                      {new Date(entry.created_at).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })}
                    </p>
                    <p className="text-xs text-[#9A9F94]">
                      {new Date(entry.created_at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" })}
                    </p>
                  </div>
                </div>

                {/* Expanded diff */}
                {expanded === entry.id && (entry.old_value || entry.new_value || entry.message) && (
                  <div className="px-4 pb-4 border-t border-[#EFECE4] pt-3">
                    {entry.message && (
                      <p className="text-xs text-[#3A433C] bg-[#F5F5F0] p-3 rounded-lg whitespace-pre-wrap break-words" dir="auto">{entry.message}</p>
                    )}
                    {renderDiff(entry)}
                    {!entry.old_value && entry.new_value && (
                      <pre className="text-xs bg-[#F5F5F0] p-3 rounded-lg overflow-auto max-h-40">
                        {JSON.stringify(entry.new_value, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 pt-2">
            <Button
              variant="outline" size="sm"
              disabled={page === 1}
              onClick={() => setPage(p => p - 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <span className="text-sm text-[#6B7268]">
              עמוד {page} מתוך {totalPages}
            </span>
            <Button
              variant="outline" size="sm"
              disabled={page === totalPages}
              onClick={() => setPage(p => p + 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
