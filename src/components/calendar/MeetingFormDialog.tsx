"use client";

import { useState, useEffect } from "react";
import { X, Calendar, Clock, MapPin, Link, Users, ChevronDown, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase, authHeader } from "@/lib/supabase/client";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/lib/utils";

interface Props {
  defaultDate?: string; // yyyy-mm-dd
  defaultStartTime?: string; // HH:MM, e.g. from clicking an hour in the calendar
  meeting?: any;
  onClose: () => void;
  onSave: () => void;
}

// Meeting times are stored as real instants (UTC). The form works in the
// browser's local wall-clock time, so convert both ways here.
function localParts(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

function plusHour(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${String(Math.min(23, h + 1)).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export default function MeetingFormDialog({ defaultDate, defaultStartTime, meeting, onClose, onSave }: Props) {
  const { user } = useAuthStore();
  const [title, setTitle]         = useState(meeting?.title || "");
  const [customerId, setCustomerId] = useState(meeting?.customer_id || "");
  const [date, setDate]           = useState(
    meeting ? localParts(meeting.start_time).date : defaultDate || new Date().toLocaleDateString("en-CA")
  );
  const [startTime, setStartTime] = useState(
    meeting ? localParts(meeting.start_time).time : defaultStartTime || "09:00"
  );
  const [endTime, setEndTime]     = useState(
    meeting
      ? (meeting.end_time ? localParts(meeting.end_time).time : plusHour(localParts(meeting.start_time).time))
      : plusHour(defaultStartTime || "09:00")
  );
  const [location, setLocation]   = useState(meeting?.location || "");
  const [meetingLink, setMeetingLink] = useState(meeting?.meeting_link || "");
  const [notes, setNotes]         = useState(meeting?.notes || "");
  const [participantIds, setParticipantIds] = useState<string[]>(
    meeting?.participants?.map((p: any) => p.user?.id).filter(Boolean) || []
  );
  const [clients, setClients]     = useState<{ id: string; company_name: string; email?: string }[]>([]);
  const [employees, setEmployees] = useState<{ id: string; full_name: string; email?: string }[]>([]);
  const [saving, setSaving]       = useState(false);
  const [sendToParticipants, setSendToParticipants] = useState(true);
  const [sendToClient, setSendToClient]             = useState(false);

  // Recurrence
  const [isRecurring, setIsRecurring]           = useState<boolean>(meeting?.is_recurring || false);
  const [recurrenceType, setRecurrenceType]     = useState<string>(meeting?.recurrence_type || "weekly");
  const [recurrenceInterval, setRecurrenceInterval] = useState<number>(meeting?.recurrence_interval || 1);
  const [recurrenceDays, setRecurrenceDays]     = useState<string[]>(meeting?.recurrence_days || []);
  const [recurrenceEndType, setRecurrenceEndType] = useState<string>(meeting?.recurrence_end_type || "never");
  const [recurrenceEndDate, setRecurrenceEndDate] = useState<string>(meeting?.recurrence_end_date || "");
  const [recurrenceEndCount, setRecurrenceEndCount] = useState<number>(meeting?.recurrence_end_count || 10);

  useEffect(() => {
    supabase.from("customers").select("id,company_name,email").eq("status","active")
      .then(({ data }) => setClients(data || []));
    // Fetch via API (service role) to bypass RLS
    authHeader().then(h => fetch("/api/users", { headers: h }))
      .then(r => r.json())
      .then(json => setEmployees((json.data || []).filter((u: any) => u.role !== "client" && u.status === "active")));
  }, []);

  const handleSave = async () => {
    if (!title.trim()) { toast.error("נא להזין כותרת"); return; }
    setSaving(true);
    try {
      const startISO = new Date(`${date}T${startTime}:00`).toISOString();
      const endISO   = new Date(`${date}T${endTime}:00`).toISOString();
      if (endISO <= startISO) { toast.error("שעת הסיום חייבת להיות אחרי שעת ההתחלה"); setSaving(false); return; }

      // Collect extra emails for client contact if requested
      const clientEmail = sendToClient && customerId
        ? clients.find(c => c.id === customerId)?.email || null
        : null;

      const recurrencePayload = isRecurring ? {
        is_recurring: true,
        recurrence_type: recurrenceType,
        recurrence_interval: recurrenceInterval,
        recurrence_days: recurrenceType === "weekly" ? recurrenceDays : [],
        recurrence_end_type: recurrenceEndType,
        recurrence_end_date: recurrenceEndType === "date" ? (recurrenceEndDate || null) : null,
        recurrence_end_count: recurrenceEndType === "count" ? recurrenceEndCount : null,
      } : { is_recurring: false, recurrence_type: null, recurrence_interval: 1, recurrence_days: [], recurrence_end_type: "never", recurrence_end_date: null, recurrence_end_count: null };

      if (meeting) {
        const res = await fetch("/api/meetings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({
            id: meeting.id, title, customer_id: customerId || null,
            start_time: startISO, end_time: endISO,
            location, meeting_link: meetingLink, notes,
            participant_ids: participantIds,
            send_to_participants: sendToParticipants,
            extra_emails: clientEmail ? [clientEmail] : [],
            ...recurrencePayload,
          }),
        });
        if (!res.ok) throw new Error((await res.json()).error);
      } else {
        const res = await fetch("/api/meetings", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({
            title, customer_id: customerId || null,
            start_time: startISO, end_time: endISO,
            location, meeting_link: meetingLink, notes,
            participant_ids: participantIds,
            created_by: user?.id,
            send_to_participants: sendToParticipants,
            extra_emails: clientEmail ? [clientEmail] : [],
            ...recurrencePayload,
          }),
        });
        if (!res.ok) throw new Error((await res.json()).error);
      }
      toast.success(meeting ? "הפגישה עודכנה" : "הפגישה נוצרה");
      onSave();
    } catch (e: any) {
      toast.error(userMessage(e, "השמירה נכשלה"));
    } finally {
      setSaving(false);
    }
  };

  const toggleParticipant = (uid: string) =>
    setParticipantIds(prev => prev.includes(uid) ? prev.filter(id => id !== uid) : [...prev, uid]);

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFECE4]">
          <h2 className="font-bold text-[#24302A] text-lg">
            {meeting ? "עריכת פגישה" : "פגישה חדשה"}
          </h2>
          <button onClick={onClose} className="text-[#9A9F94] hover:text-[#3A433C]">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Title */}
          <div className="space-y-1.5">
            <Label>כותרת *</Label>
            <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="כותרת הפגישה" dir="rtl" autoFocus />
          </div>

          {/* Date & Time */}
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5 col-span-1">
              <Label className="flex items-center gap-1"><Calendar className="h-3.5 w-3.5" /> תאריך</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> התחלה</Label>
              <Input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} dir="ltr" />
            </div>
            <div className="space-y-1.5">
              <Label className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" /> סיום</Label>
              <Input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} dir="ltr" />
            </div>
          </div>

          {/* Customer */}
          <div className="space-y-1.5">
            <Label>לקוח (אופציונלי)</Label>
            <select
              value={customerId}
              onChange={e => setCustomerId(e.target.value)}
              className="w-full rounded-lg border border-[#E6E1D6] px-3 py-2 text-sm focus:outline-none focus:border-[#4F7A5F] bg-white"
              dir="rtl"
            >
              <option value="">ללא לקוח</option>
              {clients.map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}
            </select>
          </div>

          {/* Location */}
          <div className="space-y-1.5">
            <Label className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" /> מיקום</Label>
            <Input value={location} onChange={e => setLocation(e.target.value)} placeholder="כתובת, חדר ישיבות..." dir="rtl" />
          </div>

          {/* Meeting link */}
          <div className="space-y-1.5">
            <Label className="flex items-center gap-1"><Link className="h-3.5 w-3.5" /> קישור לפגישה</Label>
            <Input value={meetingLink} onChange={e => setMeetingLink(e.target.value)} placeholder="https://zoom.us/..." dir="ltr" />
          </div>

          {/* Participants */}
          <div className="space-y-1.5">
            <Label className="flex items-center gap-1">
              <Users className="h-3.5 w-3.5" /> משתתפים
              {participantIds.length > 0 && (
                <span className="text-xs bg-[#4F7A5F] text-white px-1.5 py-0.5 rounded-full">{participantIds.length}</span>
              )}
            </Label>
            <div className="border border-[#E6E1D6] rounded-lg max-h-32 overflow-y-auto divide-y divide-[#F5F5F0]">
              {employees.map(emp => (
                <label key={emp.id} className="flex items-center gap-2.5 px-3 py-2 hover:bg-[#F5F5F0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={participantIds.includes(emp.id)}
                    onChange={() => toggleParticipant(emp.id)}
                    className="w-4 h-4 accent-[#4F7A5F]"
                  />
                  <span className="text-sm text-[#24302A]">{emp.full_name}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Email notifications */}
          <div className="space-y-2 bg-[#F5F5F0] rounded-xl p-3 border border-[#E6E1D6]">
            <p className="text-xs font-semibold text-[#6B7268] mb-1">📧 שליחת מייל זימון</p>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" checked={sendToParticipants} onChange={e => setSendToParticipants(e.target.checked)}
                className="w-4 h-4 accent-[#4F7A5F]" />
              <span className="text-sm text-[#24302A]">שלח מייל למשתתפים שנבחרו</span>
            </label>
            <label className={cn("flex items-center gap-2.5 cursor-pointer", !customerId && "opacity-40")}>
              <input type="checkbox" checked={sendToClient} onChange={e => setSendToClient(e.target.checked)}
                disabled={!customerId} className="w-4 h-4 accent-[#4F7A5F]" />
              <span className="text-sm text-[#24302A]">
                שלח מייל ללקוח
                {customerId && clients.find(c=>c.id===customerId)?.email
                  ? ` (${clients.find(c=>c.id===customerId)?.email})`
                  : customerId ? " (אין מייל ללקוח)" : ""}
              </span>
            </label>
          </div>

          {/* Recurrence */}
          <div className="space-y-2 bg-[#F5F5F0] rounded-xl p-3 border border-[#E6E1D6]">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" checked={isRecurring} onChange={e => setIsRecurring(e.target.checked)}
                className="w-4 h-4 accent-[#4F7A5F]" />
              <span className="text-sm font-medium text-[#24302A] flex items-center gap-1.5">
                <RotateCcw className="h-4 w-4 text-[#4F7A5F]" /> אירוע חוזר
              </span>
            </label>
            {isRecurring && (
              <div className="space-y-3 pt-1">
                {/* Type + Interval */}
                <div className="flex items-center gap-2">
                  <span className="text-sm text-[#6B7268] shrink-0">חוזר כל</span>
                  <input
                    type="number" min={1} max={99} value={recurrenceInterval}
                    onChange={e => setRecurrenceInterval(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-16 h-8 border border-[#E6E1D6] rounded-lg px-2 text-sm text-center focus:outline-none focus:ring-2 focus:ring-[#4F7A5F] bg-white"
                  />
                  <select value={recurrenceType} onChange={e => setRecurrenceType(e.target.value)}
                    className="flex-1 h-8 border border-[#E6E1D6] rounded-lg px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#4F7A5F]">
                    <option value="daily">ימים</option>
                    <option value="weekly">שבועות</option>
                    <option value="monthly">חודשים</option>
                    <option value="yearly">שנים</option>
                    <option value="custom">ימים (מותאם)</option>
                  </select>
                </div>

                {/* Days of week (weekly only) */}
                {recurrenceType === "weekly" && (
                  <div className="flex gap-1.5 flex-wrap">
                    {[["0","א׳"],["1","ב׳"],["2","ג׳"],["3","ד׳"],["4","ה׳"],["5","ו׳"],["6","ש׳"]].map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setRecurrenceDays(prev =>
                          prev.includes(val) ? prev.filter(d => d !== val) : [...prev, val]
                        )}
                        className={cn(
                          "w-9 h-9 rounded-full text-xs font-semibold border transition-colors",
                          recurrenceDays.includes(val)
                            ? "bg-[#4F7A5F] text-white border-[#4F7A5F]"
                            : "bg-white text-[#3A433C] border-[#E6E1D6] hover:border-[#4F7A5F]"
                        )}
                      >{label}</button>
                    ))}
                  </div>
                )}

                {/* End condition */}
                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#6B7268]">תנאי סיום</p>
                  <div className="flex gap-3">
                    {[["never","ללא הגבלה"],["date","תאריך"],["count","מספר פעמים"]].map(([val, label]) => (
                      <label key={val} className="flex items-center gap-1.5 cursor-pointer">
                        <input type="radio" name="recEnd" value={val}
                          checked={recurrenceEndType === val}
                          onChange={() => setRecurrenceEndType(val)}
                          className="accent-[#4F7A5F]" />
                        <span className="text-sm text-[#3A433C]">{label}</span>
                      </label>
                    ))}
                  </div>
                  {recurrenceEndType === "date" && (
                    <input type="date" value={recurrenceEndDate} onChange={e => setRecurrenceEndDate(e.target.value)}
                      className="w-full h-9 border border-[#E6E1D6] rounded-lg px-3 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#4F7A5F]" />
                  )}
                  {recurrenceEndType === "count" && (
                    <div className="flex items-center gap-2">
                      <input type="number" min={1} max={999} value={recurrenceEndCount}
                        onChange={e => setRecurrenceEndCount(Math.max(1, parseInt(e.target.value) || 1))}
                        className="w-20 h-9 border border-[#E6E1D6] rounded-lg px-3 text-sm text-center bg-white focus:outline-none focus:ring-2 focus:ring-[#4F7A5F]" />
                      <span className="text-sm text-[#6B7268]">פעמים</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Notes */}
          <div className="space-y-1.5">
            <Label>הערות</Label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
              placeholder="הערות נוספות..."
              className="w-full rounded-lg border border-[#E6E1D6] px-3 py-2 text-sm focus:outline-none focus:border-[#4F7A5F] resize-none"
              dir="rtl"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#EFECE4] flex gap-3">
          <Button onClick={handleSave} loading={saving} className="flex-1">
            {meeting ? "שמור שינויים" : "צור פגישה"}
          </Button>
          <Button variant="outline" onClick={onClose}>ביטול</Button>
        </div>
      </div>
    </div>
  );
}
