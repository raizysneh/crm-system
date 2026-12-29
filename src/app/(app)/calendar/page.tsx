"use client";

import { useState, useEffect, useRef } from "react";
import {
  ChevronRight, ChevronLeft, Plus, MapPin, Link as LinkIcon, Pencil, Trash2,
  CalendarDays, Menu, X, Repeat, ExternalLink, Building2,
} from "lucide-react";
import Header from "@/components/layout/Header";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, authHeader } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import Link from "next/link";
import MeetingFormDialog from "@/components/calendar/MeetingFormDialog";
import {
  getHebrewDateStr, getIsraeliHolidays,
  hebrewMonthBounds, hebrewMonthLabel, hebrewDayLetter, shiftHebrewMonth,
} from "@/lib/hebrewCalendar";

const DAYS_HE    = ["ראשון","שני","שלישי","רביעי","חמישי","שישי","שבת"];
const DAYS_LETTER = ["א","ב","ג","ד","ה","ו","ש"];
const MONTHS_HE  = ["ינואר","פברואר","מרץ","אפריל","מאי","יוני","יולי","אוגוסט","ספטמבר","אוקטובר","נובמבר","דצמבר"];

const HOUR_H = 48;          // px per hour in the day/week grid
const SNAP_MIN = 15;        // drag/drop snaps to quarter hours
const DAY_MIN = 24 * 60;

type ViewMode = "day" | "week" | "month" | "agenda";
type EvType = "task" | "meeting" | "overdue" | "holiday";

interface CalEvent {
  id: string;
  title: string;
  date: string;      // yyyy-mm-dd (local)
  type: EvType;
  color: string;
  time?: string;
  endTime?: string;
  startMin?: number; // minutes since local midnight — meetings only
  endMin?: number;
  recurring?: boolean;
  customer_name?: string;
  location?: string;
  meeting_link?: string;
  notes?: string;
  raw?: any;
}

const TYPES: { type: EvType; label: string; color: string }[] = [
  { type: "meeting", label: "פגישות",        color: "#3b82f6" },
  { type: "task",    label: "משימות לביצוע", color: "#f59e0b" },
  { type: "overdue", label: "משימות באיחור", color: "#ef4444" },
  { type: "holiday", label: "מועדי ישראל",   color: "#8b5cf6" },
];
const COLOR: Record<EvType, string> = Object.fromEntries(TYPES.map(t => [t.type, t.color])) as Record<EvType, string>;

const pad = (n: number) => String(n).padStart(2, "0");
function toYMD(d: Date) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseYMD(s: string) { return new Date(s + "T12:00:00"); }
function addDays(s: string, n: number) { const d = parseYMD(s); d.setDate(d.getDate() + n); return toYMD(d); }
function hhmm(min: number) { return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; }
function timeStr(d: Date) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function longDate(s: string) { const d = parseYMD(s); return `יום ${DAYS_HE[d.getDay()]}, ${d.getDate()} ב${MONTHS_HE[d.getMonth()]}`; }

function generateRecurringInstances(m: any, rangeFrom: Date, rangeTo: Date): any[] {
  if (!m.is_recurring || !m.recurrence_type) return [m];

  const startDt  = new Date(m.start_time);
  const endDt    = m.end_time ? new Date(m.end_time) : null;
  const duration = endDt ? endDt.getTime() - startDt.getTime() : 0;
  const interval = Math.max(1, m.recurrence_interval || 1);
  const maxCount = m.recurrence_end_type === "count" ? Math.min(m.recurrence_end_count || 100, 500) : 500;
  const seriesEnd = m.recurrence_end_type === "date" && m.recurrence_end_date
    ? new Date(m.recurrence_end_date + "T23:59:59") : null;

  const instances: any[] = [];
  const current = new Date(startDt);
  let count = 0;

  while (count < maxCount && current <= rangeTo) {
    if (seriesEnd && current > seriesEnd) break;
    if (current >= rangeFrom) {
      const instEnd = endDt ? new Date(current.getTime() + duration) : null;
      instances.push({ ...m, start_time: current.toISOString(), end_time: instEnd?.toISOString() || m.end_time });
    }
    count++;
    switch (m.recurrence_type) {
      case "daily":   current.setDate(current.getDate() + interval); break;
      case "weekly":  current.setDate(current.getDate() + 7 * interval); break;
      case "monthly": current.setMonth(current.getMonth() + interval); break;
      case "yearly":  current.setFullYear(current.getFullYear() + interval); break;
      case "custom":  current.setDate(current.getDate() + interval); break;
      default: return instances.length ? instances : [m];
    }
  }
  return instances;
}

/** Side-by-side columns for overlapping timed events, like Google Calendar. */
function layoutTimed(evs: CalEvent[]) {
  const sorted = [...evs].sort((a, b) => a.startMin! - b.startMin! || b.endMin! - a.endMin!);
  const out: { ev: CalEvent; col: number; cols: number }[] = [];
  let cluster: { ev: CalEvent; col: number }[] = [];
  let colsEnd: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const n = colsEnd.length;
    cluster.forEach(c => out.push({ ...c, cols: n }));
    cluster = []; colsEnd = [];
  };
  for (const ev of sorted) {
    const end = Math.max(ev.endMin!, ev.startMin! + 20);
    if (ev.startMin! >= clusterEnd) { flush(); clusterEnd = -1; }
    let col = colsEnd.findIndex(e => e <= ev.startMin!);
    if (col === -1) { col = colsEnd.length; colsEnd.push(end); } else colsEnd[col] = end;
    cluster.push({ ev, col });
    clusterEnd = Math.max(clusterEnd, end);
  }
  flush();
  return out;
}

export default function CalendarPage() {
  const { user } = useAuthStore();
  const [viewMode, setViewMode]       = useState<ViewMode>("week");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [miniDate, setMiniDate]       = useState(new Date());
  const [events, setEvents]           = useState<CalEvent[]>([]);
  const [loading, setLoading]         = useState(true);
  const [showMeetingForm, setShowMeetingForm] = useState(false);
  const [editMeeting, setEditMeeting] = useState<any>(null);
  const [formDefaultDate, setFormDefaultDate] = useState<string | undefined>();
  const [formDefaultTime, setFormDefaultTime] = useState<string | undefined>();
  const [employees, setEmployees]     = useState<{ id: string; full_name: string }[]>([]);
  const [filterEmployee, setFilterEmployee] = useState("me");
  const [dragEvent, setDragEvent]     = useState<CalEvent | null>(null);
  const [panelOpen, setPanelOpen]     = useState(true);
  const [hiddenTypes, setHiddenTypes] = useState<Set<EvType>>(new Set());
  const [dateSystem, setDateSystem]   = useState<"gregorian" | "hebrew">("gregorian");
  const [pop, setPop]                 = useState<{ ev: CalEvent; x: number; y: number } | null>(null);
  const [now, setNow]                 = useState(new Date());
  const grabOffsetMin = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const year  = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const todayStr = toYMD(now);
  const curStr = toYMD(currentDate);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (user?.role === "admin") {
      supabase.from("users").select("id,full_name").in("role", ["admin", "employee"]).eq("status", "active")
        .then(({ data }) => setEmployees(data || []));
    }
  }, [user]);

  // Day/week: open scrolled to the working hours (or to "now" when it's later).
  useEffect(() => {
    if (viewMode !== "day" && viewMode !== "week") return;
    const el = scrollRef.current;
    if (!el) return;
    const nowMin = new Date().getHours() * 60;
    el.scrollTop = Math.max(0, (Math.max(7.5 * 60, nowMin - 120) / 60) * HOUR_H);
  }, [viewMode]);

  // Keyboard shortcuts like Google Calendar (by key position, so they work in Hebrew layout too).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || showMeetingForm) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "Escape") { setPop(null); return; }
      const map: Record<string, ViewMode> = { KeyD: "day", KeyW: "week", KeyM: "month", KeyA: "agenda" };
      if (map[e.code]) { setViewMode(map[e.code]); return; }
      if (e.code === "KeyT") { setCurrentDate(new Date()); setMiniDate(new Date()); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showMeetingForm]);

  const loadEvents = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const from = new Date(year, month - 1, 1).toISOString();
      const to   = new Date(year, month + 2, 0, 23, 59, 59).toISOString();
      const result: CalEvent[] = [];
      const today = toYMD(new Date());

      let taskQuery = supabase
        .from("tasks")
        .select("id,title,due_date,status,assigned_user_id,customer:customers(company_name)")
        .not("due_date", "is", null)
        .gte("due_date", from)
        .lte("due_date", to)
        .neq("status", "completed")
        .neq("status", "cancelled");

      if (user.role === "employee" || filterEmployee === "me") taskQuery = taskQuery.eq("assigned_user_id", user.id);
      else if (filterEmployee !== "all") taskQuery = taskQuery.eq("assigned_user_id", filterEmployee);

      const { data: tasks } = await taskQuery;
      tasks?.forEach(t => {
        const d = t.due_date.split("T")[0];
        const type: EvType = d < today ? "overdue" : "task";
        result.push({ id: t.id, title: t.title, date: d, type, color: COLOR[type], customer_name: (t.customer as any)?.company_name });
      });

      const res = await fetch(`/api/meetings?from=${from}&to=${to}`, { headers: await authHeader() });
      const json = await res.json();
      const targetId = filterEmployee === "me" ? user.id : filterEmployee === "all" ? null : filterEmployee;
      (json.data || [])
        .filter((m: any) => {
          if (!targetId) return true;
          const ids: string[] = (m.participants || []).map((p: any) => p.user?.id).filter(Boolean);
          return m.created_by === targetId || ids.includes(targetId);
        })
        .forEach((m: any) => {
          generateRecurringInstances(m, new Date(from), new Date(to)).forEach((inst, idx) => {
            const s = new Date(inst.start_time);
            const e = inst.end_time ? new Date(inst.end_time) : null;
            const startMin = s.getHours() * 60 + s.getMinutes();
            let endMin = e ? (toYMD(e) === toYMD(s) ? e.getHours() * 60 + e.getMinutes() : DAY_MIN) : startMin + 60;
            if (endMin <= startMin) endMin = Math.min(DAY_MIN, startMin + 30);
            result.push({
              id: m.is_recurring ? `${m.id}_${idx}` : m.id,
              title: inst.title,
              date: toYMD(s),
              type: "meeting", color: COLOR.meeting,
              time: timeStr(s), endTime: e ? timeStr(e) : undefined,
              startMin, endMin,
              recurring: !!m.is_recurring,
              customer_name: inst.customer?.company_name,
              location: inst.location,
              meeting_link: inst.meeting_link,
              notes: inst.notes,
              raw: m, // always the original row, for edit/delete
            });
          });
        });

      getIsraeliHolidays(new Date(from), new Date(to)).forEach((names, dateStr) => {
        names.forEach((name, idx) => {
          result.push({ id: `holiday_${dateStr}_${idx}`, title: name, date: dateStr, type: "holiday", color: COLOR.holiday });
        });
      });

      setEvents(result);
    } catch { toast.error("שגיאה בטעינה"); }
    finally { setLoading(false); }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { Promise.resolve().then(loadEvents); }, [month, year, user, filterEmployee]);

  const visible = events.filter(e => !hiddenTypes.has(e.type));
  const eventsOn = (d: string) => visible.filter(e => e.date === d);
  const allDayOn = (d: string) => eventsOn(d).filter(e => e.type !== "meeting");
  const timedOn  = (d: string) => eventsOn(d).filter(e => e.type === "meeting");
  const sortDay  = (evs: CalEvent[]) => [...evs].sort((a, b) =>
    (a.type === "meeting" ? 1 : 0) - (b.type === "meeting" ? 1 : 0) || (a.startMin ?? 0) - (b.startMin ?? 0));

  // ── Actions ────────────────────────────────────────────────────────────────

  const openNew = (date: string, time?: string) => {
    setPop(null);
    setEditMeeting(null);
    setFormDefaultDate(date);
    setFormDefaultTime(time);
    setShowMeetingForm(true);
  };

  const openEvent = (ev: CalEvent, e: React.MouseEvent) => {
    e.stopPropagation();
    setPop({ ev, x: e.clientX, y: e.clientY });
  };

  const handleDrop = async (newDate: string, newStartMin?: number) => {
    const ev = dragEvent;
    setDragEvent(null);
    if (!ev || ev.type === "holiday") return;
    try {
      if (ev.type === "meeting") {
        if (ev.recurring) { toast.info("פגישה חוזרת מזיזים דרך עריכת הפגישה"); return; }
        const m = ev.raw;
        const oldStart = new Date(m.start_time);
        const oldEnd   = m.end_time ? new Date(m.end_time) : null;
        const [y, mo, d] = newDate.split("-").map(Number);
        const ns = new Date(oldStart);
        ns.setFullYear(y, mo - 1, d);
        if (newStartMin !== undefined) ns.setHours(Math.floor(newStartMin / 60), newStartMin % 60, 0, 0);
        if (ns.getTime() === oldStart.getTime()) return;
        const ne = oldEnd ? new Date(ns.getTime() + (oldEnd.getTime() - oldStart.getTime())) : null;
        const res = await fetch("/api/meetings", {
          method: "PATCH", headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({ id: m.id, start_time: ns.toISOString(), end_time: ne?.toISOString() }),
        });
        if (!res.ok) throw new Error();
        toast.success("הפגישה הועברה");
      } else {
        if (ev.date === newDate) return;
        const res = await fetch("/api/tasks", {
          method: "PATCH", headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({ id: ev.id, due_date: newDate }),
        });
        if (!res.ok) throw new Error();
        toast.success("תאריך המשימה עודכן");
      }
      loadEvents();
    } catch { toast.error("ההעברה נכשלה"); }
  };

  const handleDeleteMeeting = async (ev: CalEvent) => {
    const id = ev.raw?.id || ev.id;
    if (!confirm(ev.recurring ? "זו פגישה חוזרת. למחוק את כל הסדרה?" : "למחוק פגישה זו?")) return;
    const res = await fetch(`/api/meetings?id=${id}`, { method: "DELETE", headers: await authHeader() });
    if (res.ok) { toast.success("הפגישה נמחקה"); setPop(null); loadEvents(); }
    else toast.error("שגיאה במחיקה");
  };

  // ── Ranges ─────────────────────────────────────────────────────────────────

  const hebBounds  = dateSystem === "hebrew" ? hebrewMonthBounds(currentDate) : null;
  const monthStart = hebBounds ? hebBounds.first : new Date(year, month, 1);
  const monthEnd   = hebBounds ? hebBounds.last  : new Date(year, month + 1, 0);
  const monthStartStr = toYMD(monthStart);
  const monthEndStr   = toYMD(monthEnd);

  // Month grid: whole weeks, with the neighbouring months' days greyed out.
  const monthCells: string[] = [];
  {
    let d = addDays(monthStartStr, -monthStart.getDay());
    while (d <= monthEndStr || monthCells.length % 7 !== 0) { monthCells.push(d); d = addDays(d, 1); }
  }

  const weekStart = addDays(curStr, -currentDate.getDay());
  const weekDays  = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const gridDays  = viewMode === "day" ? [curStr] : weekDays;

  const inView = (d: string) =>
    viewMode === "day" ? d === curStr
    : viewMode === "week" ? d >= weekDays[0] && d <= weekDays[6]
    : d >= monthStartStr && d <= monthEndStr;

  const nav = (dir: number) => {
    setPop(null);
    let next: Date;
    if (viewMode === "day")       { next = new Date(currentDate); next.setDate(next.getDate() + dir); }
    else if (viewMode === "week") { next = new Date(currentDate); next.setDate(next.getDate() + dir * 7); }
    else if (dateSystem === "hebrew") next = shiftHebrewMonth(currentDate, dir);
    else next = new Date(year, month + dir, 1);
    setCurrentDate(next);
    setMiniDate(next);
  };

  const goTo = (d: string, view?: ViewMode) => {
    const dt = parseYMD(d);
    setCurrentDate(dt);
    setMiniDate(dt);
    if (view) setViewMode(view);
  };

  const headerLabel = () => {
    if (viewMode === "day") return `${longDate(curStr)} ${year}`;
    if (viewMode === "week") {
      const a = parseYMD(weekDays[0]), b = parseYMD(weekDays[6]);
      if (dateSystem === "hebrew") {
        const ha = hebrewMonthBounds(a), hb = hebrewMonthBounds(b);
        return ha.hm === hb.hm ? hebrewMonthLabel(ha.hy, ha.hm) : `${hebrewMonthLabel(ha.hy, ha.hm)} – ${hebrewMonthLabel(hb.hy, hb.hm)}`;
      }
      if (a.getMonth() === b.getMonth()) return `${MONTHS_HE[a.getMonth()]} ${a.getFullYear()}`;
      if (a.getFullYear() === b.getFullYear()) return `${MONTHS_HE[a.getMonth()]} – ${MONTHS_HE[b.getMonth()]} ${b.getFullYear()}`;
      return `${MONTHS_HE[a.getMonth()]} ${a.getFullYear()} – ${MONTHS_HE[b.getMonth()]} ${b.getFullYear()}`;
    }
    if (hebBounds) return hebrewMonthLabel(hebBounds.hy, hebBounds.hm);
    return `${MONTHS_HE[month]} ${year}`;
  };

  // ── Pieces ─────────────────────────────────────────────────────────────────

  const dragProps = (ev: CalEvent) => {
    const can = ev.type !== "holiday" && !ev.recurring;
    return {
      draggable: can,
      onDragStart: (e: React.DragEvent) => {
        if (!can) { e.preventDefault(); return; }
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        grabOffsetMin.current = ev.type === "meeting" ? ((e.clientY - r.top) / HOUR_H) * 60 : 0;
        e.dataTransfer.effectAllowed = "move";
        setPop(null);
        setDragEvent(ev);
      },
      onDragEnd: () => setDragEvent(null),
    };
  };

  /** A filled bar: tasks, holidays, and meetings in the month grid. */
  const chip = (ev: CalEvent, month = false) => {
    if (month && ev.type === "meeting") {
      return (
        <button key={ev.id} {...dragProps(ev)} onClick={e => openEvent(ev, e)}
          className="w-full flex items-center gap-1 px-1 py-px rounded text-[11px] text-[#3A433C] hover:bg-[#EFECE4] text-right">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ev.color }} />
          <span className="text-[#6B7268] shrink-0 tabular-nums" dir="ltr">{ev.time}</span>
          <span className="truncate font-medium">{ev.title}</span>
        </button>
      );
    }
    return (
      <button key={ev.id} {...dragProps(ev)} onClick={e => openEvent(ev, e)}
        className="w-full block truncate text-right rounded px-1.5 py-px text-[11px] font-medium text-white hover:brightness-95"
        style={{ backgroundColor: ev.color }}>
        {ev.title}
      </button>
    );
  };

  const dayNumber = (d: string, size: "sm" | "md" | "lg" = "md") => {
    const dt = parseYMD(d);
    const isToday = d === todayStr;
    const label = dateSystem === "hebrew" ? hebrewDayLetter(dt) : dt.getDate();
    return (
      <button
        onClick={e => { e.stopPropagation(); goTo(d, "day"); }}
        title="מעבר ליום"
        className={cn(
          "rounded-full inline-flex items-center justify-center font-medium transition-colors",
          size === "lg" ? "min-w-11 h-11 px-1 text-2xl" : size === "md" ? "min-w-7 h-7 px-1 text-sm" : "min-w-6 h-6 px-0.5 text-xs",
          isToday ? "bg-[#4F7A5F] text-white hover:bg-[#3E6350]" : "text-[#24302A] hover:bg-[#EFECE4]"
        )}>
        {label}
      </button>
    );
  };

  const secondaryDate = (d: string) => {
    const dt = parseYMD(d);
    return dateSystem === "hebrew" ? `${dt.getDate()} ${MONTHS_HE[dt.getMonth()]}` : getHebrewDateStr(dt, true);
  };

  // ── Day / week grid ────────────────────────────────────────────────────────

  const TimeGrid = () => {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return (
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
        {/* Sticky header: day names + all-day row, inside the scroller so columns line up */}
        <div className="sticky top-0 z-20 bg-white border-b border-[#E6E1D6]">
          <div className="flex">
            <div className="w-16 shrink-0" />
            {gridDays.map(d => {
              const dt = parseYMD(d);
              const isToday = d === todayStr;
              return (
                <div key={d} className="flex-1 min-w-0 text-center pt-2 pb-1 border-r border-[#EFECE4]">
                  <div className={cn("text-[11px] font-semibold", isToday ? "text-[#4F7A5F]" : "text-[#6B7268]")}>
                    {DAYS_HE[dt.getDay()]}
                  </div>
                  {dayNumber(d, viewMode === "day" ? "lg" : "md")}
                  <div className="text-[10px] text-[#9A9F94] truncate">{secondaryDate(d)}</div>
                </div>
              );
            })}
          </div>
          <div className="flex">
            <div className="w-16 shrink-0 text-[10px] text-[#9A9F94] text-center pt-1.5">כל היום</div>
            {gridDays.map(d => (
              <div key={d}
                className={cn("flex-1 min-w-0 border-r border-[#EFECE4] p-0.5 space-y-0.5 min-h-[28px] max-h-[96px] overflow-y-auto",
                  dragEvent && dragEvent.type !== "meeting" && "bg-[#EEF3EF]/60")}
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); handleDrop(d); }}>
                {allDayOn(d).map(ev => chip(ev))}
              </div>
            ))}
          </div>
        </div>

        {/* Hours */}
        <div className="flex relative" style={{ height: 24 * HOUR_H }}>
          <div className="w-16 shrink-0 relative">
            {Array.from({ length: 23 }, (_, i) => i + 1).map(h => (
              <span key={h} className="absolute left-2 right-0 text-[10px] text-[#9A9F94] text-center tabular-nums"
                style={{ top: h * HOUR_H - 7 }} dir="ltr">{pad(h)}:00</span>
            ))}
          </div>
          {gridDays.map(d => {
            const laid = layoutTimed(timedOn(d));
            const isToday = d === todayStr;
            return (
              <div key={d}
                className={cn("flex-1 min-w-0 relative border-r border-[#EFECE4] cursor-pointer", isToday && "bg-[#EEF3EF]/40")}
                style={{
                  backgroundImage: "linear-gradient(to bottom, #EFECE4 1px, transparent 1px)",
                  backgroundSize: `100% ${HOUR_H}px`,
                }}
                onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect();
                  const min = Math.floor(((e.clientY - r.top) / HOUR_H) * 2) * 30;
                  openNew(d, hhmm(Math.min(min, DAY_MIN - 60)));
                }}
                onDragOver={e => e.preventDefault()}
                onDrop={e => {
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  if (dragEvent?.type !== "meeting") { handleDrop(d); return; }
                  const dur = (dragEvent.endMin ?? 0) - (dragEvent.startMin ?? 0);
                  let min = ((e.clientY - r.top) / HOUR_H) * 60 - grabOffsetMin.current;
                  min = Math.round(min / SNAP_MIN) * SNAP_MIN;
                  min = Math.max(0, Math.min(DAY_MIN - Math.max(dur, SNAP_MIN), min));
                  handleDrop(d, min);
                }}>
                {laid.map(({ ev, col, cols }) => {
                  const top = (ev.startMin! / 60) * HOUR_H;
                  const h = Math.max(((ev.endMin! - ev.startMin!) / 60) * HOUR_H, 20);
                  const short = h < 40;
                  return (
                    <button key={ev.id} {...dragProps(ev)} onClick={e => openEvent(ev, e)}
                      className={cn(
                        "absolute rounded-md px-1.5 text-right text-white overflow-hidden border border-white/70 hover:brightness-95 hover:z-10 shadow-sm",
                        short ? "py-0 leading-[18px]" : "py-1",
                        dragEvent?.id === ev.id && "opacity-50",
                        pop?.ev.id === ev.id && "ring-2 ring-[#24302A]/40 z-10"
                      )}
                      style={{
                        top, height: h,
                        right: `calc(${(col / cols) * 100}% + 1px)`,
                        width: `calc(${100 / cols}% - 4px)`,
                        backgroundColor: ev.color,
                      }}>
                      {short ? (
                        <span className="block truncate text-[11px]">
                          <span className="font-semibold">{ev.title}</span>
                          <span className="opacity-85">, <span dir="ltr">{ev.time}</span></span>
                        </span>
                      ) : (
                        <>
                          <span className="block text-[12px] font-semibold leading-tight line-clamp-2">
                            {ev.recurring && <Repeat className="inline h-3 w-3 ml-0.5 -mt-0.5" />}{ev.title}
                          </span>
                          <span className="block text-[11px] opacity-90 tabular-nums" dir="ltr">
                            {ev.time}{ev.endTime ? ` – ${ev.endTime}` : ""}
                          </span>
                          {h >= 64 && ev.customer_name && <span className="block text-[11px] opacity-90 truncate">{ev.customer_name}</span>}
                        </>
                      )}
                    </button>
                  );
                })}
                {isToday && (
                  <div className="absolute left-0 right-0 z-10 pointer-events-none" style={{ top: (nowMin / 60) * HOUR_H }}>
                    <div className="h-[2px] bg-red-500" />
                    <div className="absolute -right-1.5 -top-[5px] w-3 h-3 rounded-full bg-red-500" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // ── Month grid ─────────────────────────────────────────────────────────────

  const MonthGrid = () => {
    const rows = monthCells.length / 7;
    const max = rows > 5 ? 3 : 4;
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="grid grid-cols-7 border-b border-[#E6E1D6]">
          {DAYS_HE.map(d => (
            <div key={d} className="text-center text-[11px] font-semibold text-[#6B7268] py-2">{d}</div>
          ))}
        </div>
        <div className="flex-1 min-h-0 grid grid-cols-7" style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
          {monthCells.map(d => {
            const evs = sortDay(eventsOn(d));
            const outside = d < monthStartStr || d > monthEndStr;
            return (
              <div key={d}
                className={cn("border-b border-l border-[#EFECE4] p-1 overflow-hidden cursor-pointer transition-colors hover:bg-[#FAFAF7]",
                  outside && "bg-[#F9F9F6]", dragEvent && "hover:bg-[#EEF3EF]")}
                onClick={() => openNew(d)}
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); handleDrop(d); }}>
                <div className={cn("flex items-center justify-center gap-1 mb-0.5", outside && "opacity-50")}>
                  {dayNumber(d, "sm")}
                  <span className="text-[9px] text-[#9A9F94] truncate">{secondaryDate(d)}</span>
                </div>
                <div className={cn("space-y-px", outside && "opacity-60")}>
                  {evs.slice(0, max).map(ev => chip(ev, true))}
                  {evs.length > max && (
                    <button onClick={e => { e.stopPropagation(); goTo(d, "day"); }}
                      className="w-full text-right px-1 text-[11px] font-semibold text-[#6B7268] hover:bg-[#EFECE4] rounded">
                      עוד {evs.length - max}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // ── Agenda ─────────────────────────────────────────────────────────────────

  const Agenda = () => {
    const days: string[] = [];
    for (let d = monthStartStr; d <= monthEndStr; d = addDays(d, 1)) if (eventsOn(d).length) days.push(d);
    if (loading) return <div className="p-8 text-center text-[#9A9F94]">טוען...</div>;
    if (!days.length) return (
      <div className="p-12 text-center text-[#9A9F94]">
        <CalendarDays className="h-12 w-12 mx-auto mb-3 opacity-20" />
        <p>אין אירועים בתקופה הזו</p>
      </div>
    );
    return (
      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#EFECE4]">
        {days.map(d => {
          const dt = parseYMD(d);
          return (
            <div key={d} className="flex gap-4 px-6 py-3">
              <div className="w-28 shrink-0 flex items-start gap-2">
                {dayNumber(d)}
                <div className="pt-1">
                  <div className={cn("text-xs font-semibold", d === todayStr ? "text-[#4F7A5F]" : "text-[#6B7268]")}>
                    {MONTHS_HE[dt.getMonth()]}, {DAYS_HE[dt.getDay()]}
                  </div>
                  <div className="text-[10px] text-[#9A9F94]">{getHebrewDateStr(dt, true)}</div>
                </div>
              </div>
              <div className="flex-1 space-y-0.5">
                {sortDay(eventsOn(d)).map(ev => (
                  <button key={ev.id} onClick={e => openEvent(ev, e)}
                    className="w-full flex items-center gap-3 px-2 py-1.5 rounded-lg hover:bg-[#F5F5F0] text-right">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: ev.color }} />
                    <span className="w-28 shrink-0 text-xs text-[#6B7268] tabular-nums" dir="ltr">
                      {ev.time ? `${ev.time}${ev.endTime ? ` – ${ev.endTime}` : ""}` : "כל היום"}
                    </span>
                    <span className="text-sm font-medium text-[#24302A] truncate">{ev.title}</span>
                    {ev.customer_name && <span className="text-xs text-[#9A9F94] truncate">· {ev.customer_name}</span>}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  // ── Mini month (side panel) ────────────────────────────────────────────────

  const miniMonth = () => {
    const my = miniDate.getFullYear(), mm = miniDate.getMonth();
    const first = new Date(my, mm, 1);
    const cells: string[] = [];
    let d = addDays(toYMD(first), -first.getDay());
    for (let i = 0; i < 42; i++) { cells.push(d); d = addDays(d, 1); }
    return (
      <div>
        <div className="flex items-center justify-between mb-1 px-1">
          <span className="text-sm font-semibold text-[#24302A]">{MONTHS_HE[mm]} {my}</span>
          <div className="flex">
            <button onClick={() => setMiniDate(new Date(my, mm - 1, 1))} className="p-1 rounded-full hover:bg-[#EFECE4]" aria-label="חודש קודם">
              <ChevronRight className="h-4 w-4 text-[#6B7268]" />
            </button>
            <button onClick={() => setMiniDate(new Date(my, mm + 1, 1))} className="p-1 rounded-full hover:bg-[#EFECE4]" aria-label="חודש הבא">
              <ChevronLeft className="h-4 w-4 text-[#6B7268]" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-center">
          {DAYS_LETTER.map(l => <div key={l} className="text-[10px] font-semibold text-[#9A9F94] py-1">{l}</div>)}
          {cells.map(c => {
            const dt = parseYMD(c);
            const isToday = c === todayStr;
            const isCur = c === curStr;
            const other = dt.getMonth() !== mm;
            return (
              <button key={c} onClick={() => { setCurrentDate(dt); if (viewMode === "agenda") setViewMode("day"); }}
                className={cn("relative h-7 text-[11px] flex items-center justify-center", inView(c) && !isToday && "bg-[#EEF3EF]")}>
                <span className={cn("w-6 h-6 rounded-full flex items-center justify-center transition-colors",
                  isToday ? "bg-[#4F7A5F] text-white font-semibold"
                  : isCur ? "bg-[#CFE0D4] text-[#24302A] font-semibold"
                  : other ? "text-[#B8BCB3] hover:bg-[#EFECE4]" : "text-[#3A433C] hover:bg-[#EFECE4]")}>
                  {dateSystem === "hebrew" ? hebrewDayLetter(dt) : dt.getDate()}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  // ── Event popover ──────────────────────────────────────────────────────────

  const Popover = () => {
    if (!pop) return null;
    const { ev } = pop;
    const W = 340;
    const left = Math.max(8, Math.min(pop.x - W / 2, window.innerWidth - W - 8));
    const top  = Math.max(8, Math.min(pop.y + 14, window.innerHeight - 320));
    const isTask = ev.type === "task" || ev.type === "overdue";
    const typeLabel = TYPES.find(t => t.type === ev.type)?.label;
    return (
      <>
        <div className="fixed inset-0 z-40" onClick={() => setPop(null)} />
        <div className="fixed z-50 bg-white rounded-2xl shadow-2xl border border-[#E6E1D6] overflow-hidden" style={{ left, top, width: W }} dir="rtl">
          <div className="flex items-center justify-end gap-0.5 px-2 pt-2">
            {ev.type === "meeting" && user?.role === "admin" && (
              <>
                <button onClick={() => { setEditMeeting(ev.raw); setPop(null); setShowMeetingForm(true); }}
                  className="p-2 rounded-full hover:bg-[#F5F5F0] text-[#6B7268]" title="עריכה"><Pencil className="h-4 w-4" /></button>
                <button onClick={() => handleDeleteMeeting(ev)}
                  className="p-2 rounded-full hover:bg-red-50 text-red-500" title="מחיקה"><Trash2 className="h-4 w-4" /></button>
              </>
            )}
            {isTask && (
              <Link href={`/tasks/${ev.id}`} className="p-2 rounded-full hover:bg-[#F5F5F0] text-[#6B7268]" title="פתיחת המשימה">
                <ExternalLink className="h-4 w-4" />
              </Link>
            )}
            <button onClick={() => setPop(null)} className="p-2 rounded-full hover:bg-[#F5F5F0] text-[#6B7268]" title="סגירה">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="px-5 pb-5 space-y-3">
            <div className="flex items-start gap-3">
              <span className="w-3.5 h-3.5 rounded mt-1.5 shrink-0" style={{ backgroundColor: ev.color }} />
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-[#24302A] leading-snug break-words">{ev.title}</h3>
                <p className="text-sm text-[#6B7268] mt-0.5">
                  {longDate(ev.date)}
                  {ev.time && <><span className="mx-1.5">·</span><span dir="ltr" className="inline-block">{ev.time}{ev.endTime ? ` – ${ev.endTime}` : ""}</span></>}
                </p>
                <p className="text-[11px] text-[#9A9F94]">{getHebrewDateStr(parseYMD(ev.date))}</p>
              </div>
            </div>
            <div className="space-y-2 text-sm text-[#3A433C] pr-6">
              {typeLabel && <p className="text-xs text-[#9A9F94]">{typeLabel}</p>}
              {ev.recurring && <p className="flex items-center gap-2"><Repeat className="h-4 w-4 text-[#9A9F94]" />פגישה חוזרת</p>}
              {ev.customer_name && <p className="flex items-center gap-2"><Building2 className="h-4 w-4 text-[#9A9F94]" />{ev.customer_name}</p>}
              {ev.location && <p className="flex items-center gap-2"><MapPin className="h-4 w-4 text-[#9A9F94]" />{ev.location}</p>}
              {ev.meeting_link && (
                <a href={ev.meeting_link} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 text-blue-600 hover:underline">
                  <LinkIcon className="h-4 w-4" />הצטרפות לפגישה
                </a>
              )}
              {ev.notes && <p className="text-[#6B7268] whitespace-pre-wrap">{ev.notes}</p>}
              {isTask && (
                <Link href={`/tasks/${ev.id}`} className="inline-flex items-center gap-1 text-[#4F7A5F] font-medium hover:underline">
                  פתיחת המשימה
                </Link>
              )}
            </div>
          </div>
        </div>
      </>
    );
  };

  // ── Layout ─────────────────────────────────────────────────────────────────

  return (
    <div>
      <Header title="לוח שנה" />
      <div className="flex h-[calc(100vh-4rem)] bg-white">

        {/* Side panel */}
        {panelOpen && (
          <aside className="w-64 shrink-0 border-l border-[#EFECE4] p-4 space-y-6 overflow-y-auto">
            <button onClick={() => openNew(curStr)}
              className="flex items-center gap-3 pl-6 pr-4 py-3.5 rounded-2xl bg-white shadow-md hover:shadow-lg border border-[#EFECE4] text-[#24302A] font-medium transition-shadow">
              <Plus className="h-6 w-6 text-[#4F7A5F]" />
              יצירה
            </button>

            {miniMonth()}

            {user?.role === "admin" && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[#6B7268] px-1">הצגת היומן של</p>
                <Select value={filterEmployee} onValueChange={setFilterEmployee}>
                  <SelectTrigger className="w-full text-sm"><SelectValue placeholder="הצג יומן של" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="me">היומן שלי</SelectItem>
                    <SelectItem value="all">כולם</SelectItem>
                    {employees.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#6B7268] px-1 mb-1">היומנים שלי</p>
              {TYPES.map(t => {
                const on = !hiddenTypes.has(t.type);
                return (
                  <label key={t.type} className="flex items-center gap-3 px-1 py-1.5 rounded-lg hover:bg-[#F5F5F0] cursor-pointer text-sm text-[#3A433C]">
                    <span className="w-[18px] h-[18px] rounded flex items-center justify-center border-2 shrink-0"
                      style={{ backgroundColor: on ? t.color : "transparent", borderColor: t.color }}>
                      {on && <svg viewBox="0 0 12 12" className="w-3 h-3 text-white"><path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>}
                    </span>
                    <input type="checkbox" className="sr-only" checked={on}
                      onChange={() => setHiddenTypes(prev => {
                        const n = new Set(prev);
                        if (n.has(t.type)) n.delete(t.type); else n.add(t.type);
                        return n;
                      })} />
                    {t.label}
                  </label>
                );
              })}
            </div>
          </aside>
        )}

        {/* Main */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Toolbar */}
          <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[#EFECE4]">
            <button onClick={() => setPanelOpen(v => !v)} className="p-2 rounded-full hover:bg-[#F5F5F0] text-[#6B7268]" title="תפריט צד">
              <Menu className="h-5 w-5" />
            </button>
            <button onClick={() => { setCurrentDate(new Date()); setMiniDate(new Date()); }}
              className="px-4 py-1.5 text-sm font-medium border border-[#D9D4C8] rounded-full hover:bg-[#F5F5F0] text-[#24302A]"
              title="היום (T)">
              היום
            </button>
            <button onClick={() => nav(-1)} className="p-1.5 rounded-full hover:bg-[#F5F5F0]" aria-label="הקודם">
              <ChevronRight className="h-5 w-5 text-[#6B7268]" />
            </button>
            <button onClick={() => nav(1)} className="p-1.5 rounded-full hover:bg-[#F5F5F0]" aria-label="הבא">
              <ChevronLeft className="h-5 w-5 text-[#6B7268]" />
            </button>
            <h2 className="text-xl text-[#24302A] font-normal mr-1 truncate">{headerLabel()}</h2>
            {loading && <span className="text-xs text-[#9A9F94]">טוען…</span>}

            <div className="flex-1" />

            <div className="flex items-center border border-[#D9D4C8] rounded-full overflow-hidden">
              {([
                { k: "gregorian" as const, label: "לועזי" },
                { k: "hebrew" as const, label: "עברי" },
              ]).map(({ k, label }) => (
                <button key={k} onClick={() => setDateSystem(k)}
                  className={cn("px-3 py-1.5 text-sm transition-colors",
                    dateSystem === k ? "bg-[#DCE8DF] text-[#24302A] font-medium" : "text-[#6B7268] hover:bg-[#F5F5F0]")}>
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center border border-[#D9D4C8] rounded-full overflow-hidden">
              {([
                { k: "day" as ViewMode,    label: "יום",     key: "D" },
                { k: "week" as ViewMode,   label: "שבוע",    key: "W" },
                { k: "month" as ViewMode,  label: "חודש",    key: "M" },
                { k: "agenda" as ViewMode, label: "סדר יום", key: "A" },
              ]).map(({ k, label, key }) => (
                <button key={k} onClick={() => { setViewMode(k); setPop(null); }} title={`${label} (${key})`}
                  className={cn("px-3.5 py-1.5 text-sm transition-colors",
                    viewMode === k ? "bg-[#DCE8DF] text-[#24302A] font-medium" : "text-[#6B7268] hover:bg-[#F5F5F0]")}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {(viewMode === "day" || viewMode === "week") && TimeGrid()}
          {viewMode === "month" && MonthGrid()}
          {viewMode === "agenda" && Agenda()}
        </div>
      </div>

      {Popover()}

      {showMeetingForm && (
        <MeetingFormDialog
          key={`${editMeeting?.id ?? "new"}_${formDefaultDate}_${formDefaultTime}`}
          defaultDate={formDefaultDate}
          defaultStartTime={formDefaultTime}
          meeting={editMeeting}
          onClose={() => { setShowMeetingForm(false); setEditMeeting(null); }}
          onSave={() => { setShowMeetingForm(false); setEditMeeting(null); loadEvents(); }}
        />
      )}
    </div>
  );
}
