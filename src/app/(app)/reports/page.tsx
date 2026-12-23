"use client";

import { useState, useEffect, useRef } from "react";
import { Download, BarChart3, ChevronRight, Play, Users, FileSpreadsheet, FileText, ChevronDown, List, AlignJustify, CalendarDays, PieChart, Building2 } from "lucide-react";
import Header from "@/components/layout/Header";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { supabase, authHeader } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";
import { useTimerStore } from "@/store/timerStore";
import { useReportsFilterStore } from "@/store/reportsFilterStore";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";
import { formatDurationSeconds, formatHours, secondsToHoursDecimal, cn, israelDateString, israelDayStartISO, israelDayEndISO, israelMonthRange, addDaysToDate } from "@/lib/utils";
import * as XLSX from "xlsx";
import { openMonthlyReport } from "@/components/reports/MonthlyReportsPanel";
import { durationBetween, startFromEnd, parseDuration, formatDuration, resolveTimes } from "@/lib/timeEdit";

// ── Types ──────────────────────────────────────────────────────────────────

type ReportType = "detailed" | "summary" | "weekly" | "breakdown";

// Categorical palette (validated for CVD-safe adjacent contrast — see the
// dataviz skill). Fixed order, never cycled/reassigned; a group past the 8th
// slot folds into "אחר" (gray) instead of generating a new hue.
const PIE_COLORS = ["#2a78d6","#eb6834","#1baf7a","#eda100","#e87ba4","#008300","#4a3aa7","#e34948"];
const PIE_OTHER_COLOR = "#9A9F94";

interface Entry {
  id: string; user_id: string; customer_id: string | null; task_id: string | null;
  project_id: string | null; start_time: string; end_time: string | null;
  duration: number; notes: string | null;
  customer?: { id: string; company_name: string } | null;
  task?: { id: string; title: string } | null;
  project?: { id: string; name: string } | null;
  user?: { id: string; full_name: string } | null;
}
interface CustomerGroup { customer_id: string | null; customer_name: string; totalSeconds: number; entries: Entry[]; }
interface DayGroup {
  date: string; label: string; totalSeconds: number; entries: Entry[];
  customerBreakdown: { key: string; name: string; seconds: number; count: number }[];
}

// ── Constants ──────────────────────────────────────────────────────────────

const DAYS_HE    = ["ראשון","שני","שלישי","רביעי","חמישי","שישי","שבת"];
const MONTHS_HE  = ["ינואר","פברואר","מרץ","אפריל","מאי","יוני","יולי","אוגוסט","ספטמבר","אוקטובר","נובמבר","דצמבר"];

// ── Helpers ────────────────────────────────────────────────────────────────

function isoToLocalTime(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
}
function toLocalDate(iso: string) {
  // The Israel calendar day an entry belongs to (used to group the report by day).
  return israelDateString(new Date(iso));
}
function dayLabel(dateStr: string) {
  // dateStr is a calendar date (YYYY-MM-DD): read it as-is, with no time-zone shift.
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${DAYS_HE[dt.getUTCDay()]}, ${dt.getUTCDate()} ${MONTHS_HE[dt.getUTCMonth()]}`;
}
function applyTimeToISO(baseISO: string, timeStr: string) {
  const base = new Date(baseISO);
  const [h,m] = timeStr.split(":").map(Number);
  if (isNaN(h)||isNaN(m)) return baseISO;
  base.setHours(h,m,0,0);
  return base.toISOString();
}

const PDF_STYLE = `
  @import url('https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;600;700&display=swap');
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Heebo',Arial,sans-serif;font-size:13px;line-height:1.6;color:#34473B;padding:28px 32px;direction:rtl}
  h1{font-size:22px;font-weight:700;margin-bottom:6px;color:#24302A;letter-spacing:-0.3px}
  .meta{font-size:12px;color:#6B7268;margin-bottom:24px}
  .summary{display:flex;gap:14px;margin-bottom:24px;flex-wrap:wrap}
  .stat{background:#EEF3EF;border:1.5px solid #C9DCCF;border-radius:10px;padding:12px 20px;min-width:110px}
  .stat-val{font-size:22px;font-weight:700;color:#4F7A5F;letter-spacing:-0.5px}
  .stat-lbl{font-size:11px;color:#6B7268;margin-top:2px;font-weight:500}
  table{width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden}
  thead{background:#4F7A5F}
  th{padding:10px 14px;text-align:right;font-size:12px;font-weight:600;color:white;letter-spacing:0.2px}
  td{padding:9px 14px;font-size:13px;border-bottom:1px solid #EFECE4;color:#3E4F44}
  tr:nth-child(even) td{background:#F5F5F0}
  tr:hover td{background:#EEF3EF}
  .dur{font-family:'Courier New',monospace;color:#4F7A5F;font-weight:700;font-size:13px}
  .day-header{background:#E6E1D6;font-weight:700;padding:10px 14px;font-size:14px;margin-top:16px;border-radius:6px;display:flex;justify-content:space-between;align-items:center}
  .day-total{color:#4F7A5F;font-family:'Courier New',monospace;font-size:14px}
  .sub-row td{padding:7px 14px 7px 24px;font-size:12px;border-bottom:1px solid #F5F5F0;color:#55645A}
  .footer{margin-top:28px;padding-top:12px;border-top:1px solid #E6E1D6;font-size:11px;color:#9A9F94;text-align:center}
  @media print{@page{margin:18mm;size:A4}body{padding:0}tr{page-break-inside:avoid}}
`;

// ── Customer dot color ─────────────────────────────────────────────────────

const DOT_COLORS = ["#ef4444","#f97316","#eab308","#22c55e","#06b6d4","#3b82f6","#8b5cf6","#ec4899","#14b8a6","#f43f5e"];
function customerDotColor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return DOT_COLORS[Math.abs(h) % DOT_COLORS.length];
}

// ── EntryRow header ────────────────────────────────────────────────────────

const ENTRY_COLS = "minmax(0,2fr) minmax(0,2fr) 120px 120px 110px 40px";

export function EntryRowHeader({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="grid px-5 py-2.5 text-sm font-semibold text-[#9A9F94] bg-[#F5F5F0] border-b border-[#EFECE4]"
      style={{ gridTemplateColumns: ENTRY_COLS }}>
      <span>לקוח{isAdmin ? " / עובד" : ""}</span>
      <span>הערות</span>
      <span dir="ltr" className="text-center">התחלה</span>
      <span dir="ltr" className="text-center">סיום</span>
      <span dir="ltr" className="text-center">משך</span>
      <span />
    </div>
  );
}

// ── EntryRow — inline-editable row ─────────────────────────────────────────

function EntryRow({ entry, clients, isAdmin, onRefresh, onContinue }: {
  entry: Entry; clients: {id:string;company_name:string}[];
  isAdmin: boolean; onRefresh: ()=>void; onContinue: (e:Entry)=>void;
}) {
  const [notes,    setNotes]    = useState(entry.notes||"");
  const [startVal, setStartVal] = useState(isoToLocalTime(entry.start_time));
  const [endVal,   setEndVal]   = useState(entry.end_time ? isoToLocalTime(entry.end_time) : "");
  const [durSecs,  setDurSecs]  = useState(entry.duration||0);
  const [durVal,   setDurVal]   = useState(formatDuration(entry.duration||0));
  const [custId,   setCustId]   = useState(entry.customer_id||"");
  const dirty = useRef(false);
  const mark  = () => { dirty.current = true; };
  const setDur = (secs:number) => { setDurSecs(secs); setDurVal(formatDuration(secs)); };

  // Start or end changed → the total follows. Total changed → the start follows.
  const onStartChange = (val:string) => {
    setStartVal(val);
    if (endVal) setDur(durationBetween(val, endVal));
    mark();
  };
  const onEndChange = (val:string) => {
    setEndVal(val);
    if (val) setDur(durationBetween(startVal, val));
    mark();
  };
  const onDurChange = (val:string) => {
    setDurVal(val);
    const secs = parseDuration(val);
    if (secs === null) return;
    setDurSecs(secs);
    if (endVal) setStartVal(startFromEnd(endVal, secs));
    mark();
  };

  const handleRowBlur = async (e:React.FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    if (!dirty.current) return;
    dirty.current = false;
    const times = resolveTimes({ startISO: entry.start_time, endISO: entry.end_time, startVal, endVal,
      durationSecs: durSecs, applyTime: applyTimeToISO });
    const headers = { "Content-Type": "application/json", ...(await authHeader()) };
    fetch("/api/time-entries",{method:"PATCH",headers,
      body:JSON.stringify({id:entry.id,customer_id:custId||null,task_id:entry.task_id,notes,...times})
    }).then(r=>{ if(!r.ok)toast.error("שגיאה בשמירה"); else onRefresh(); });
  };

  const dotColor = customerDotColor(entry.customer?.company_name || "ללא לקוח");
  const fi = "bg-transparent border border-transparent rounded px-1.5 py-1 focus:bg-white focus:border-[#E6E1D6] focus:outline-none hover:border-[#E6E1D6] transition-colors w-full";

  return (
    <div
      className="grid items-center px-5 py-4 hover:bg-[#f8fffe] group gap-3 border-b border-[#EFECE4] last:border-0"
      style={{ gridTemplateColumns: ENTRY_COLS }}
      onBlur={handleRowBlur}
    >
      {/* Customer + employee */}
      <div className="flex items-center gap-3 min-w-0">
        <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
        <div className="min-w-0 flex-1">
          {isAdmin ? (
            <select value={custId} onChange={e=>{setCustId(e.target.value);mark();}}
              className="w-full bg-transparent text-base font-semibold text-[#24302A] border border-transparent rounded px-1 hover:border-[#E6E1D6] focus:border-[#E6E1D6] focus:outline-none focus:bg-white transition-colors truncate">
              <option value="">ללא לקוח</option>
              {clients.map(c=><option key={c.id} value={c.id}>{c.company_name}</option>)}
            </select>
          ) : (
            <p className="text-base font-semibold text-[#24302A] truncate">
              {entry.customer?.company_name || "ללא לקוח"}
            </p>
          )}
          {entry.user && (
            <p className="text-sm text-[#9A9F94] truncate leading-none mt-0.5">{entry.user.full_name}</p>
          )}
        </div>
      </div>

      {/* Notes */}
      <input
        value={notes} onChange={e=>{setNotes(e.target.value);mark();}}
        placeholder="ללא הערות"
        className={cn(fi, "text-base text-[#6B7268]")}
      />

      {/* Start */}
      <input
        type="time" value={startVal} onChange={e=>onStartChange(e.target.value)}
        className={cn(fi, "font-mono text-base text-[#3A433C] text-center")}
        dir="ltr"
      />

      {/* End */}
      <input
        type="time" value={endVal} onChange={e=>onEndChange(e.target.value)}
        placeholder="--:--"
        className={cn(fi, "font-mono text-base text-[#3A433C] text-center")}
        dir="ltr"
      />

      {/* Duration */}
      <input
        value={durVal} onChange={e=>onDurChange(e.target.value)}
        onBlur={()=>setDurVal(formatDuration(durSecs))}
        className={cn(fi, "font-mono text-base font-bold text-[#4F7A5F] text-center")}
        dir="ltr" title="שעות:דקות, למשל 1:30"
      />

      {/* Continue */}
      <button onClick={()=>onContinue(entry)} title="המשך טיימר"
        className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg hover:bg-green-50 text-[#4F7A5F] transition-opacity flex items-center justify-center">
        <Play className="h-3.5 w-3.5 fill-current" />
      </button>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────

export default function ReportsPage() {
  const { user } = useAuthStore();
  const { startTimer } = useTimerStore();

  const [entries,  setEntries]  = useState<Entry[]>([]);
  const [clients,  setClients]  = useState<{id:string;company_name:string}[]>([]);
  const [employees,setEmployees]= useState<{id:string;full_name:string}[]>([]);
  const [loading,  setLoading]  = useState(true);
  // Filters/view persist across navigation (see reportsFilterStore) — the page
  // component unmounts on route change, so this can't just be local state.
  const {
    filterClient, filterEmployee, dateFrom, dateTo, quickFilter, reportType, includeEmployee, breakdownBy,
    setFilterClient, setFilterEmployee, setDateFrom, setDateTo, setQuickFilter, setReportType, setIncludeEmployee, setBreakdownBy,
  } = useReportsFilterStore();
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [expandedDays,   setExpandedDays]   = useState<Set<string>>(new Set());
  const [exportOpen,      setExportOpen]     = useState(false);

  useEffect(()=>{ loadData(); }, [filterClient,filterEmployee,dateFrom,dateTo]);

  useEffect(()=>{
    // All ranges are Israel calendar days, whatever time zone the computer is set to.
    const today = israelDateString();
    switch(quickFilter){
      case "today":   setDateFrom(today); setDateTo(today); break;
      case "yesterday":{ const y=addDaysToDate(today,-1); setDateFrom(y); setDateTo(y); break; }
      case "week":    setDateFrom(addDaysToDate(today,-7)); setDateTo(today); break;
      case "month": {
        // The whole current month: the 1st through the last day.
        const r = israelMonthRange(0); setDateFrom(r.from); setDateTo(r.to);
        break;
      }
      case "lastMonth": {
        const r = israelMonthRange(-1); setDateFrom(r.from); setDateTo(r.to);
        break;
      }
    }
  },[quickFilter]);

  const loadData = async () => {
    if(!user) return;
    // Dates are filled from the quick filter right after mount; wait for them.
    if(!dateFrom || !dateTo) return;
    setLoading(true);
    try {
      const fromISO = israelDayStartISO(dateFrom);
      const toISO   = israelDayEndISO(dateTo);
      const params  = new URLSearchParams({from:fromISO,to:toISO,role:user.role});
      // For employees: always filter to their own entries
      if(user.role==="employee") params.set("user_id",user.id);
      // For admin: pass user_id when filtering by specific employee
      else if(user.role==="admin" && filterEmployee!=="all") params.set("user_id",filterEmployee);
      if(filterClient!=="all") params.set("customer_id",filterClient);

      const [er,cr,ur] = await Promise.all([
        authHeader().then(h=>fetch(`/api/time-entries?${params}`,{headers:h})).then(r=>r.json()),
        supabase.from("customers").select("id,company_name").eq("status","active"),
        user.role==="admin" ? supabase.from("users").select("id,full_name").neq("role","client") : Promise.resolve({data:[]}),
      ]);
      if(er.error){ toast.error(userMessage(er.error)); setEntries([]); }
      else {
        let rows: Entry[] = er.data || [];
        // Safety net: client-side filter by user_id (direct UUID on the entry, always reliable)
        if (user.role === "admin" && filterEmployee !== "all") {
          rows = rows.filter(e => e.user_id === filterEmployee);
        }
        if (filterClient !== "all") {
          rows = rows.filter(e => e.customer_id === filterClient);
        }
        setEntries(rows);
      }
      setClients(cr.data||[]);
      setEmployees(ur.data||[]);
    } catch(e:any){ toast.error(userMessage(e)); }
    finally{ setLoading(false); }
  };

  // ── Computed groups ──────────────────────────────────────────────────────

  const totalSeconds = entries.reduce((s,e)=>s+(e.duration||0),0);

  // flat customer groups (for summary & weekly views)
  const customerGroups: CustomerGroup[] = (() => {
    const map = new Map<string,CustomerGroup>();
    for(const e of entries){
      const k=e.customer_id||"__none__";
      if(!map.has(k)) map.set(k,{customer_id:e.customer_id,customer_name:e.customer?.company_name||"ללא לקוח",totalSeconds:0,entries:[]});
      const g=map.get(k)!; g.totalSeconds+=e.duration||0; g.entries.push(e);
    }
    return Array.from(map.values()).sort((a,b)=>b.totalSeconds-a.totalSeconds);
  })();

  // flat employee groups (breakdown view, admin only)
  interface EmployeeGroup { user_id: string | null; user_name: string; totalSeconds: number; entries: Entry[]; }
  const employeeGroups: EmployeeGroup[] = (() => {
    const map = new Map<string,EmployeeGroup>();
    for(const e of entries){
      const k=e.user_id||"__none__";
      if(!map.has(k)) map.set(k,{user_id:e.user_id,user_name:e.user?.full_name||"לא ידוע",totalSeconds:0,entries:[]});
      const g=map.get(k)!; g.totalSeconds+=e.duration||0; g.entries.push(e);
    }
    return Array.from(map.values()).sort((a,b)=>b.totalSeconds-a.totalSeconds);
  })();

  // Pie-ready slices for the breakdown view — folds anything past the 8-color
  // categorical slot into a single "אחר" slice instead of generating a new hue.
  interface PieSlice { key: string; name: string; seconds: number; color: string; }
  const pieSlices: PieSlice[] = (() => {
    const named = breakdownBy === "employee"
      ? employeeGroups.map(g=>({key:g.user_id||"__none__",name:g.user_name,seconds:g.totalSeconds}))
      : customerGroups.map(g=>({key:g.customer_id||"__none__",name:g.customer_name,seconds:g.totalSeconds}));
    const head = named.slice(0,8).map((s,i)=>({...s,color:PIE_COLORS[i]}));
    const rest = named.slice(8);
    if(rest.length){
      const restSeconds = rest.reduce((s,r)=>s+r.seconds,0);
      head.push({key:"__other__",name:`אחר (${rest.length})`,seconds:restSeconds,color:PIE_OTHER_COLOR});
    }
    return head;
  })();

  const donutGradient = (() => {
    if (totalSeconds === 0 || pieSlices.length === 0) return "#EFECE4";
    let acc = 0;
    const stops = pieSlices.map(s => {
      const pct = (s.seconds/totalSeconds)*100;
      const from = acc; acc += pct;
      return `${s.color} ${from}% ${acc}%`;
    });
    return `conic-gradient(${stops.join(", ")})`;
  })();

  // nested: day → (customer+project) → entries  — for detailed view
  interface CustProjGroup {
    key: string;          // "custId__projId"
    label: string;        // "תלמונים – ניהול עבודה" | "תלמונים"
    customer_id: string | null;
    customer_name: string;
    project_id: string | null;
    totalSeconds: number;
    entries: Entry[];
  }
  interface DetailedDay {
    date: string; label: string; totalSeconds: number;
    custProjGroups: CustProjGroup[];
  }

  const detailedDays: DetailedDay[] = (() => {
    const dayMap = new Map<string, DetailedDay>();
    for (const e of entries) {
      const d = toLocalDate(e.start_time);
      if (!dayMap.has(d)) dayMap.set(d, { date:d, label:dayLabel(d), totalSeconds:0, custProjGroups:[] });
      const day = dayMap.get(d)!;
      day.totalSeconds += e.duration || 0;

      const cpKey = `${e.customer_id||"__none__"}__${e.project_id||"__none__"}`;
      let cpg = day.custProjGroups.find(g=>g.key===cpKey);
      if (!cpg) {
        const custName = e.customer?.company_name || "ללא לקוח";
        const projName = e.project?.name || null;
        cpg = { key:cpKey, label: projName ? `${custName} – ${projName}` : custName,
          customer_id:e.customer_id, customer_name:custName,
          project_id:e.project_id||null, totalSeconds:0, entries:[] };
        day.custProjGroups.push(cpg);
      }
      cpg.totalSeconds += e.duration || 0;
      cpg.entries.push(e);
    }
    const arr = Array.from(dayMap.values());
    arr.sort((a,b)=>b.date.localeCompare(a.date));
    arr.forEach(d => d.custProjGroups.sort((a,b)=>b.totalSeconds-a.totalSeconds));
    return arr;
  })();

  const dayGroups: DayGroup[] = (() => {
    const map = new Map<string,DayGroup>();
    for(const e of entries){
      const d = toLocalDate(e.start_time);
      if(!map.has(d)) map.set(d,{date:d,label:dayLabel(d),totalSeconds:0,entries:[],customerBreakdown:[]});
      const g=map.get(d)!;
      g.totalSeconds+=e.duration||0;
      g.entries.push(e);
      const ck=e.customer_id||"__none__";
      const cb=g.customerBreakdown.find(c=>c.key===ck);
      if(cb){ cb.seconds+=e.duration||0; cb.count++; }
      else g.customerBreakdown.push({key:ck,name:e.customer?.company_name||"ללא לקוח",seconds:e.duration||0,count:1});
    }
    const arr=Array.from(map.values()); arr.sort((a,b)=>b.date.localeCompare(a.date)); return arr;
  })();

  // ── Helpers ──────────────────────────────────────────────────────────────

  // expandedGroups key = "date__custProjKey" for detailed view; "custId" for summary
  const toggleGroup = (k:string) => setExpandedGroups(p=>{ const n=new Set(p); n.has(k)?n.delete(k):n.add(k); return n; });
  const toggleDay   = (k:string) => setExpandedDays(  p=>{ const n=new Set(p); n.has(k)?n.delete(k):n.add(k); return n; });

  const handleContinue = (e:Entry) => {
    startTimer({customer_id:e.customer_id||undefined,customer_name:e.customer?.company_name,
      task_id:e.task_id||undefined,task_title:e.task?.title,project_id:e.project_id||undefined});
    toast.success("טיימר הופעל");
  };

  // ── Export data builders ──────────────────────────────────────────────────

  const buildDetailedRows = () => entries.map(e => {
    const r: Record<string,string> = {
      תאריך: new Date(e.start_time).toLocaleDateString("he-IL",{timeZone:"Asia/Jerusalem"}),
      לקוח:  e.customer?.company_name||"ללא לקוח",
      התחלה: isoToLocalTime(e.start_time),
      סיום:  e.end_time ? isoToLocalTime(e.end_time) : "",
      "משך (שע')": secondsToHoursDecimal(e.duration||0).toFixed(2),
      "משך":        formatDurationSeconds(e.duration||0),
      הערות:        e.notes||"",
    };
    if(includeEmployee) r["עובד"]=e.user?.full_name||"";
    return r;
  });

  const buildSummaryRows = () => customerGroups.map(g => {
    const employees_set = [...new Set(g.entries.map(e=>e.user?.full_name).filter(Boolean))].join(", ");
    const r: Record<string,string> = {
      לקוח: g.customer_name,
      "סה\"כ שעות": secondsToHoursDecimal(g.totalSeconds).toFixed(2),
      "משך":        formatDurationSeconds(g.totalSeconds),
      "מספר רשומות": String(g.entries.length),
    };
    if(includeEmployee) r["עובדים"]=employees_set;
    return r;
  });

  const buildWeeklyRows = () => {
    const rows: Record<string,string>[] = [];
    for(const day of dayGroups){
      rows.push({ יום: day.label, "סה\"כ שעות": formatDurationSeconds(day.totalSeconds), לקוח:"", הערה:"" });
      for(const cb of day.customerBreakdown){
        const r: Record<string,string> = { יום:"", "סה\"כ שעות": formatDurationSeconds(cb.seconds), לקוח:cb.name, "הערה":`${cb.count} רשומות` };
        rows.push(r);
      }
    }
    return rows;
  };

  const getRows = () => reportType==="summary" ? buildSummaryRows() : reportType==="weekly" ? buildWeeklyRows() : buildDetailedRows();
  const reportTitle = () => {
    const base = `${dateFrom} – ${dateTo}`;
    if(reportType==="summary") return `דוח מקוצר · ${base}`;
    if(reportType==="weekly")  return `דוח שבועי · ${base}`;
    return `דוח מפורט · ${base}`;
  };

  // ── Export handlers ──────────────────────────────────────────────────────

  const handleExportCSV = () => {
    setExportOpen(false);
    const rows=getRows(); if(!rows.length) return;
    const headers=Object.keys(rows[0]);
    const escapeCSV = (v: any) => `"${String(v ?? "").replace(/"/g,'""')}"`;
    const csv=[headers.map(escapeCSV).join(","),...rows.map(r=>Object.values(r).map(escapeCSV).join(","))].join("\n");
    const blob=new Blob(["﻿"+csv],{type:"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a"); a.href=url; a.download=`דוח_${dateFrom}_${dateTo}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = () => {
    setExportOpen(false);
    const rows=getRows(); if(!rows.length) return;
    const ws=XLSX.utils.json_to_sheet(rows,{header:Object.keys(rows[0])});
    ws["!cols"]=Object.keys(rows[0]).map(()=>({wch:16}));
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,"דוח זמנים");
    XLSX.writeFile(wb,`דוח_${dateFrom}_${dateTo}.xlsx`);
  };

  // A real PDF for one client and one month, made on the server and saved under Documents.
  const handleMonthlyPdf = async () => {
    setExportOpen(false);
    if (filterClient === "all") { toast.error("יש לבחור לקוח אחד כדי להפיק דוח חודשי"); return; }
    const month = dateFrom.slice(0, 7);
    const toastId = toast.loading("מפיק דוח PDF...");
    try {
      const res = await fetch("/api/reports/monthly", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ customer_id: filterClient, month }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      toast.success("הדוח הופק כטיוטה ונשמר במסמכים. הוא לא נשלח ללקוח.", { id: toastId });
      openMonthlyReport(json.data.id);
    } catch (e) {
      toast.error(userMessage(e, "הפקת הדוח נכשלה"), { id: toastId });
    }
  };

  const handleExportPDF = () => {
    setExportOpen(false);
    const title = reportTitle();
    const totalStr = formatDurationSeconds(totalSeconds);
    const now = new Date();
    const nowStr = `${now.toLocaleDateString("he-IL",{timeZone:"Asia/Jerusalem"})} ${now.toLocaleTimeString("he-IL",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Jerusalem"})}`;

    let bodyHTML = "";

    if(reportType==="detailed"){
      const empCol = includeEmployee ? "<th>עובד</th>" : "";
      bodyHTML = `<table><thead><tr><th>תאריך</th>${empCol}<th>לקוח</th><th>התחלה</th><th>סיום</th><th>משך</th><th>הערות</th></tr></thead><tbody>
        ${entries.map(e=>`<tr><td>${new Date(e.start_time).toLocaleDateString("he-IL",{timeZone:"Asia/Jerusalem"})}</td>
          ${includeEmployee?`<td>${e.user?.full_name||""}</td>`:""}
          <td>${e.customer?.company_name||"ללא לקוח"}</td>
          <td dir="ltr">${isoToLocalTime(e.start_time)}</td>
          <td dir="ltr">${e.end_time?isoToLocalTime(e.end_time):""}</td>
          <td dir="ltr" class="dur">${formatDurationSeconds(e.duration||0)}</td>
          <td>${e.notes||""}</td></tr>`).join("")}
      </tbody></table>`;
    } else if(reportType==="summary"){
      const empCol = includeEmployee ? "<th>עובדים</th>" : "";
      bodyHTML = `<table><thead><tr><th>לקוח</th><th>סה"כ שעות</th><th>רשומות</th>${empCol}</tr></thead><tbody>
        ${customerGroups.map(g=>{
          const emps=[...new Set(g.entries.map(e=>e.user?.full_name).filter(Boolean))].join(", ");
          return `<tr><td>${g.customer_name}</td>
            <td dir="ltr" class="dur">${formatDurationSeconds(g.totalSeconds)}</td>
            <td>${g.entries.length}</td>
            ${includeEmployee?`<td>${emps}</td>`:""}
          </tr>`;
        }).join("")}
      </tbody></table>`;
    } else {
      // weekly
      bodyHTML = dayGroups.map(day=>`
        <div class="day-header">${day.label} &nbsp;<span class="day-total">${formatDurationSeconds(day.totalSeconds)}</span></div>
        <table><thead><tr><th>לקוח</th><th>שעות</th><th>רשומות</th>${includeEmployee?"<th>עובדים</th>":""}</tr></thead><tbody>
          ${day.customerBreakdown.map(cb=>{
            const emps=includeEmployee?[...new Set(day.entries.filter(e=>(e.customer_id||"__none__")===cb.key).map(e=>e.user?.full_name).filter(Boolean))].join(", "):"";
            return `<tr class="sub-row"><td>${cb.name}</td><td dir="ltr" class="dur">${formatDurationSeconds(cb.seconds)}</td>
              <td>${cb.count}</td>${includeEmployee?`<td>${emps}</td>`:""}
            </tr>`;
          }).join("")}
        </tbody></table>`).join("");
    }

    const html=`<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="UTF-8"><title>${title}</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;600;700&display=swap" rel="stylesheet">
      <style>${PDF_STYLE}</style></head><body>
      <h1>${title}</h1><p class="meta">הופק: ${nowStr}</p>
      <div class="summary">
        <div class="stat"><div class="stat-val">${totalStr}</div><div class="stat-lbl">סה"כ שעות</div></div>
        <div class="stat"><div class="stat-val">${entries.length}</div><div class="stat-lbl">רשומות</div></div>
        <div class="stat"><div class="stat-val">${customerGroups.length}</div><div class="stat-lbl">לקוחות</div></div>
      </div>${bodyHTML}
      <div class="footer">דוח זמנים · ${nowStr}</div>
      </body></html>`;

    const win=window.open("","_blank");
    if(!win) return;
    win.document.write(html); win.document.close(); win.focus();
    setTimeout(()=>win.print(), 400);
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div>
      <Header title="דוחות" />
      <div className="p-6 space-y-5">

        {/* Filters */}
        <Card><CardContent className="p-4 space-y-3">
          <div className="flex gap-2 flex-wrap">
            {[["today","היום"],["yesterday","אתמול"],["week","שבוע"],["month","החודש"],["lastMonth","חודש שעבר"]].map(([k,l])=>(
              <button key={k} onClick={()=>setQuickFilter(k)}
                className={cn("px-3 py-1.5 rounded-lg text-sm font-medium transition-colors",
                  quickFilter===k?"bg-[#4F7A5F] text-white":"bg-[#EFECE4] text-[#6B7268] hover:bg-[#E6E1D6]")}>{l}</button>
            ))}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-sm text-[#6B7268]">מ:</span>
              <Input type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setQuickFilter("custom");}} className="w-40" />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-[#6B7268]">עד:</span>
              <Input type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setQuickFilter("custom");}} className="w-40" />
            </div>
            {user?.role==="admin" && (<>
              <Select value={filterClient} onValueChange={setFilterClient}>
                <SelectTrigger className="w-40"><SelectValue placeholder="לקוח" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">כל הלקוחות</SelectItem>
                  {clients.map(c=><SelectItem key={c.id} value={c.id}>{c.company_name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filterEmployee} onValueChange={setFilterEmployee}>
                <SelectTrigger className="w-40"><SelectValue placeholder="עובד" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">כל העובדים</SelectItem>
                  {employees.map(e=><SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </>)}
            {/* Employee toggle — admin only */}
            {user?.role==="admin" && (
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <div onClick={()=>setIncludeEmployee(!includeEmployee)}
                  className={cn("w-8 h-4 rounded-full transition-colors relative shrink-0",includeEmployee?"bg-[#4F7A5F]":"bg-[#D6D3C8]")}>
                  <div className={cn("absolute top-0.5 w-3 h-3 bg-white rounded-full shadow transition-transform",includeEmployee?"translate-x-0.5":"translate-x-4")} />
                </div>
                <span className="text-sm text-[#6B7268] whitespace-nowrap">שם עובד בדוח</span>
              </label>
            )}
            {/* Export */}
            <div className="relative">
              <button onClick={()=>setExportOpen(o=>!o)}
                className="flex items-center gap-1.5 px-3 h-9 rounded-lg border border-[#E6E1D6] bg-white text-sm font-medium text-[#3A433C] hover:bg-[#F5F5F0] transition-colors">
                <Download className="h-4 w-4" /> ייצוא <ChevronDown className="h-3.5 w-3.5 text-[#9A9F94]" />
              </button>
              {exportOpen && (<>
                <div className="fixed inset-0 z-10" onClick={()=>setExportOpen(false)} />
                <div className="absolute left-0 top-full mt-1 w-56 bg-white rounded-xl shadow-lg border border-[#E6E1D6] z-20 overflow-hidden" dir="rtl">
                  {[
                    {label:"CSV",        icon:<Download className="h-4 w-4 text-[#6B7268]" />,  fn:handleExportCSV},
                    {label:"Excel (.xlsx)",icon:<FileSpreadsheet className="h-4 w-4 text-[#4F7A5F]" />,fn:handleExportExcel},
                    {label:"הדפסה / PDF",  icon:<FileText className="h-4 w-4 text-red-500" />,    fn:handleExportPDF},
                    ...(user?.role==="admin" ? [{label:"דוח חודשי ללקוח (PDF)", icon:<FileText className="h-4 w-4 text-[#4F7A5F]" />, fn:handleMonthlyPdf}] : []),
                  ].map(({label,icon,fn},i)=>(
                    <button key={label} onClick={fn}
                      className={cn("w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-[#3A433C] hover:bg-[#F5F5F0] transition-colors",i>0&&"border-t border-[#F5F5F0]")}>
                      {icon}{label}
                    </button>
                  ))}
                </div>
              </>)}
            </div>
          </div>
        </CardContent></Card>

        {/* Report type tabs */}
        <div className="flex gap-2 bg-white rounded-xl border border-[#EFECE4] p-1.5 w-fit shadow-sm">
          {([
            {k:"detailed" as ReportType, label:"דוח מפורט",     icon:<List className="h-4 w-4" />},
            {k:"summary"  as ReportType, label:"דוח מקוצר",     icon:<AlignJustify className="h-4 w-4" />},
            {k:"weekly"   as ReportType, label:"דוח שבועי",     icon:<CalendarDays className="h-4 w-4" />},
            {k:"breakdown" as ReportType, label:"פילוח",        icon:<PieChart className="h-4 w-4" />},
          ] as {k:ReportType;label:string;icon:React.ReactNode}[]).map(({k,label,icon})=>(
            <button key={k} onClick={()=>setReportType(k)}
              className={cn("flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all",
                reportType===k?"bg-[#4F7A5F] text-white shadow-sm":"text-[#6B7268] hover:bg-[#F5F5F0]")}>
              {icon}{label}
            </button>
          ))}
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-3 gap-4">
          {[
            { label: "סה\"כ שעות",  value: formatHours(totalSeconds), bg: "from-green-50 to-emerald-50/50", border: "border-green-100", color: "text-green-700",  icon: "⏱" },
            { label: "רשומות",       value: entries.length,            bg: "from-blue-50 to-sky-50/50",     border: "border-blue-100",  color: "text-blue-700",   icon: "📋" },
            { label: "לקוחות",       value: customerGroups.length,     bg: "from-violet-50 to-purple-50/50",border: "border-violet-100",color: "text-violet-700", icon: "🏢" },
          ].map(s => (
            <div key={s.label} className={`bg-gradient-to-br ${s.bg} rounded-xl border ${s.border} p-4 flex items-center gap-4`}>
              <span className="text-2xl shrink-0">{s.icon}</span>
              <div>
                <p className={`text-2xl font-bold leading-none ${s.color}`}>{s.value}</p>
                <p className="text-sm text-[#6B7268] mt-0.5">{s.label}</p>
              </div>
            </div>
          ))}
        </div>

        {/* ── DETAILED — day header + customer+project rows (expandable per row) ── */}
        {reportType==="detailed" && (
          loading ? (
            <div className="space-y-3">{[1,2,3].map(i=><div key={i} className="h-28 bg-white rounded-xl animate-pulse border border-[#EFECE4]" />)}</div>
          ) : detailedDays.length===0 ? (
            <Card><CardContent className="text-center py-12 text-[#9A9F94]">
              <BarChart3 className="h-12 w-12 mx-auto mb-3 opacity-20" /><p className="font-medium">אין נתונים לתקופה זו</p>
            </CardContent></Card>
          ) : (
            <div className="space-y-4">
              {detailedDays.map(day=>(
                <div key={day.date}>
                  {/* Day header */}
                  <div className="flex items-center justify-between px-1 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-[#9A9F94]">סה"כ:</span>
                      <span className="font-mono font-bold text-[#4F7A5F] text-sm" dir="ltr">
                        {formatDurationSeconds(day.totalSeconds)}
                      </span>
                    </div>
                    <span className="font-bold text-[#24302A] text-sm">{day.label}</span>
                  </div>

                  {/* Customer+project rows */}
                  <div className="bg-white rounded-xl border border-[#EFECE4] shadow-sm overflow-hidden divide-y divide-[#F5F5F0]">
                    {day.custProjGroups.map(cpg=>{
                      const rowKey = `${day.date}__${cpg.key}`;
                      const isOpen = expandedGroups.has(rowKey);
                      return (
                        <div key={rowKey}>
                          {/* Summary row — always visible */}
                          <button onClick={()=>toggleGroup(rowKey)}
                            className="w-full flex items-center gap-3 px-5 py-3.5 hover:bg-[#F5F5F0] transition-colors">
                            <div className={cn("text-[#9A9F94] transition-transform shrink-0", isOpen&&"rotate-90")}>
                              <ChevronRight className="h-4 w-4" />
                            </div>
                            <span className="flex-1 text-sm font-semibold text-[#24302A] text-right">{cpg.label}</span>
                            <span className="font-mono font-bold text-[#4F7A5F] text-sm" dir="ltr">
                              {formatDurationSeconds(cpg.totalSeconds)}
                            </span>
                          </button>

                          {/* Individual entries — on expand */}
                          {isOpen && (
                            <div className="border-t border-[#EFECE4]">
                              <EntryRowHeader isAdmin={user?.role==="admin"} />
                              {cpg.entries.map(entry=>(
                                <EntryRow key={entry.id} entry={entry} clients={clients}
                                  isAdmin={user?.role==="admin"} onRefresh={loadData} onContinue={handleContinue} />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {/* ── SUMMARY ── */}
        {reportType==="summary" && (
          loading ? (
            <div className="space-y-3">{[1,2,3].map(i=><div key={i} className="h-12 bg-white rounded-xl animate-pulse border border-[#EFECE4]" />)}</div>
          ) : customerGroups.length===0 ? (
            <Card><CardContent className="text-center py-12 text-[#9A9F94]">
              <BarChart3 className="h-12 w-12 mx-auto mb-3 opacity-20" /><p className="font-medium">אין נתונים לתקופה זו</p>
            </CardContent></Card>
          ) : (
            <Card><CardContent className="p-0 overflow-hidden">
              <div className="grid px-5 py-3 text-xs font-semibold text-[#6B7268] bg-[#F5F5F0] border-b border-[#EFECE4]"
                style={{gridTemplateColumns:`1fr 120px 80px${includeEmployee?" 1fr":""}` }}>
                <span>לקוח</span><span className="text-center">סה"כ שעות</span><span className="text-center">רשומות</span>
                {includeEmployee && <span>עובדים</span>}
              </div>
              <div className="divide-y divide-[#F5F5F0]">
                {customerGroups.map(g=>{
                  const pct=totalSeconds>0?(g.totalSeconds/totalSeconds)*100:0;
                  const emps=[...new Set(g.entries.map(e=>e.user?.full_name).filter(Boolean))].join(", ");
                  return (
                    <div key={g.customer_id||"__none__"}
                      className="grid items-center px-5 py-3 hover:bg-[#fafafa]"
                      style={{gridTemplateColumns:`1fr 120px 80px${includeEmployee?" 1fr":""}` }}>
                      <div>
                        <span className="font-medium text-[#24302A] text-sm">{g.customer_name}</span>
                        <div className="mt-1 h-1.5 bg-[#EFECE4] rounded-full w-48 overflow-hidden">
                          <div className="h-full bg-[#4F7A5F] rounded-full" style={{width:`${pct}%`}} />
                        </div>
                      </div>
                      <span className="font-mono font-bold text-[#4F7A5F] text-center" dir="ltr">{formatDurationSeconds(g.totalSeconds)}</span>
                      <span className="text-sm text-[#6B7268] text-center">{g.entries.length}</span>
                      {includeEmployee && <span className="text-xs text-[#9A9F94] truncate">{emps}</span>}
                    </div>
                  );
                })}
              </div>
            </CardContent></Card>
          )
        )}

        {/* ── WEEKLY ── */}
        {reportType==="weekly" && (
          loading ? (
            <div className="space-y-3">{[1,2,3].map(i=><div key={i} className="h-16 bg-white rounded-xl animate-pulse border border-[#EFECE4]" />)}</div>
          ) : dayGroups.length===0 ? (
            <Card><CardContent className="text-center py-12 text-[#9A9F94]">
              <BarChart3 className="h-12 w-12 mx-auto mb-3 opacity-20" /><p className="font-medium">אין נתונים לתקופה זו</p>
            </CardContent></Card>
          ) : (
            <div className="space-y-2">
              {dayGroups.map(day=>{
                const isOpen = expandedDays.has(day.date);
                return (
                  <div key={day.date} className="bg-white rounded-xl border border-[#EFECE4] shadow-sm overflow-hidden">
                    <button onClick={()=>toggleDay(day.date)}
                      className="w-full flex items-center gap-3 px-5 py-3.5 hover:bg-[#F5F5F0] transition-colors text-right">
                      <div className={cn("text-[#9A9F94] transition-transform shrink-0",isOpen&&"rotate-90")}><ChevronRight className="h-4 w-4" /></div>
                      <div className="flex-1 flex items-center justify-between">
                        <span className="font-semibold text-[#24302A]">{day.label}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-xs text-[#6B7268]">{day.entries.length} רשומות</span>
                          <span className="font-mono font-bold text-[#4F7A5F]" dir="ltr">{formatDurationSeconds(day.totalSeconds)}</span>
                        </div>
                      </div>
                    </button>
                    {/* Always show customer breakdown */}
                    <div className="border-t border-[#F5F5F0] divide-y divide-[#F5F5F0]">
                      {day.customerBreakdown.map(cb=>(
                        <div key={cb.key} className="flex items-center gap-3 px-8 py-2 hover:bg-[#fafafa]">
                          <div className="w-2 h-2 rounded-full bg-[#4F7A5F] opacity-60 shrink-0" />
                          <span className="text-sm text-[#3A433C] flex-1">{cb.name}</span>
                          <span className="text-xs text-[#9A9F94]">{cb.count} רשומות</span>
                          <span className="font-mono text-sm font-semibold text-[#4F7A5F] w-20 text-left" dir="ltr">{formatDurationSeconds(cb.seconds)}</span>
                        </div>
                      ))}
                    </div>
                    {/* Expanded: show individual entries */}
                    {isOpen && (
                      <div className="border-t border-[#E6E1D6]">
                        <EntryRowHeader isAdmin={user?.role==="admin"} />
                        <div className="divide-y divide-[#F5F5F0]">
                          {day.entries.map(entry=>(
                            <EntryRow key={entry.id} entry={entry} clients={clients}
                              isAdmin={user?.role==="admin"} onRefresh={loadData} onContinue={handleContinue} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* ── BREAKDOWN — pie by client/employee for the selected period ── */}
        {reportType==="breakdown" && (
          loading ? (
            <div className="h-80 bg-white rounded-xl animate-pulse border border-[#EFECE4]" />
          ) : pieSlices.length===0 ? (
            <Card><CardContent className="text-center py-12 text-[#9A9F94]">
              <PieChart className="h-12 w-12 mx-auto mb-3 opacity-20" /><p className="font-medium">אין נתונים לתקופה זו</p>
            </CardContent></Card>
          ) : (
            <Card><CardContent className="p-5">
              {user?.role==="admin" && (
                <div className="flex gap-2 mb-5">
                  <button onClick={()=>setBreakdownBy("customer")}
                    className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors",
                      breakdownBy==="customer"?"bg-[#4F7A5F] text-white":"bg-[#EFECE4] text-[#6B7268] hover:bg-[#E6E1D6]")}>
                    <Building2 className="h-3.5 w-3.5" /> לפי לקוח
                  </button>
                  <button onClick={()=>setBreakdownBy("employee")}
                    className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors",
                      breakdownBy==="employee"?"bg-[#4F7A5F] text-white":"bg-[#EFECE4] text-[#6B7268] hover:bg-[#E6E1D6]")}>
                    <Users className="h-3.5 w-3.5" /> לפי עובד
                  </button>
                </div>
              )}

              <div className="flex flex-col md:flex-row items-center gap-8">
                {/* Donut */}
                <div className="relative w-56 h-56 shrink-0">
                  <div className="w-full h-full rounded-full" style={{ background: donutGradient }} />
                  <div className="absolute inset-[20%] bg-white rounded-full flex flex-col items-center justify-center text-center shadow-[inset_0_0_0_1px_#EFECE4]">
                    <span className="text-2xl font-bold text-[#24302A] font-mono" dir="ltr">{formatHours(totalSeconds)}</span>
                    <span className="text-xs text-[#6B7268] mt-0.5 px-2">
                      {dateFrom===dateTo ? dateFrom : `${dateFrom} – ${dateTo}`}
                    </span>
                  </div>
                </div>

                {/* Legend / table — direct-labeled, never color-alone */}
                <div className="flex-1 w-full min-w-0 space-y-1">
                  {pieSlices.map(s=>{
                    const pct = totalSeconds>0 ? (s.seconds/totalSeconds)*100 : 0;
                    return (
                      <div key={s.key} className="flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-[#F5F5F0] transition-colors">
                        <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                        <span className="flex-1 text-sm font-medium text-[#24302A] truncate">{s.name}</span>
                        <span className="text-xs text-[#9A9F94] w-10 text-left shrink-0">{pct.toFixed(0)}%</span>
                        <span className="font-mono font-bold text-[#4F7A5F] text-sm w-20 text-left shrink-0" dir="ltr">
                          {formatDurationSeconds(s.seconds)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </CardContent></Card>
          )
        )}
      </div>
    </div>
  );
}
