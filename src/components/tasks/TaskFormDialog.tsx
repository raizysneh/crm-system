"use client";

import { useState, useEffect } from "react";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus, X, RotateCcw, ChevronDown, Check, Pencil, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, authHeader } from "@/lib/supabase/client";
import { Customer, User, Task, Project, Subtask } from "@/types";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";
import { useAuthStore } from "@/store/authStore";

const DAYS_HE = [
  { key:"sun", label:"א׳" }, { key:"mon", label:"ב׳" }, { key:"tue", label:"ג׳" },
  { key:"wed", label:"ד׳" }, { key:"thu", label:"ה׳" }, { key:"fri", label:"ו׳" },
  { key:"sat", label:"ש׳" },
];

const schema = z.object({
  title: z.string().min(1, "שם משימה נדרש"),
  description: z.string().optional(),
  customer_id: z.string().min(1, "לקוח נדרש"),
  project_id: z.string().optional(),
  assigned_user_id: z.string().optional(),
  priority: z.enum(["high", "medium", "low"]),
  status: z.enum(["new", "in_progress", "pending", "completed", "cancelled"]),
  due_date: z.string().optional(),
  notify_client_on_complete: z.boolean().optional(),
  notes: z.string().optional(),
  subtasks: z.array(z.object({ title: z.string().min(1) })).optional(),
  is_recurring: z.boolean().optional(),
  recurrence_type: z.enum(["daily","weekly","monthly","yearly","custom","weekdays"]).optional(),
  recurrence_interval: z.number().optional(),
  recurrence_days: z.array(z.string()).optional(),
  recurrence_month_day: z.number().optional(),
  recurrence_end_type: z.enum(["never","date","count"]).optional(),
  recurrence_end_date: z.string().optional(),
  recurrence_end_count: z.number().optional(),
});

type FormData = z.infer<typeof schema>;

interface Props {
  task?: Task | null;
  clients: Customer[];
  employees: User[];
  onClose: () => void;
  onSave: () => void;
}

export default function TaskFormDialog({ task, clients, employees, onClose, onSave }: Props) {
  const { user } = useAuthStore();
  const [loading, setLoading] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedClient, setSelectedClient] = useState(task?.customer_id || "");
  const [showRecurring, setShowRecurring] = useState(!!(task?.is_recurring));

  const { register, handleSubmit, watch, setValue, control, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      title: task?.title || "",
      description: task?.description || "",
      customer_id: task?.customer_id || "",
      project_id: task?.project_id || "",
      assigned_user_id: task?.assigned_user_id || user?.id || "",
      priority: task?.priority || "medium",
      status: task?.status || "new",
      due_date: task?.due_date ? task.due_date.split("T")[0] : "",
      notify_client_on_complete: task?.notify_client_on_complete || false,
      notes: task?.notes || "",
      subtasks: [],
      is_recurring: task?.is_recurring || false,
      recurrence_type: task?.recurrence_type || "weekly",
      recurrence_interval: task?.recurrence_interval || 1,
      recurrence_days: task?.recurrence_days || [],
      recurrence_month_day: task?.recurrence_month_day || undefined,
      recurrence_end_type: task?.recurrence_end_type || "never",
      recurrence_end_date: task?.recurrence_end_date || "",
      recurrence_end_count: task?.recurrence_end_count || 10,
    },
  });

  const { fields, append, remove } = useFieldArray({ control, name: "subtasks" });

  const watchedClient = watch("customer_id");

  useEffect(() => {
    if (watchedClient) {
      setSelectedClient(watchedClient);
      loadProjects(watchedClient);
    }
  }, [watchedClient]);

  const loadProjects = async (clientId: string) => {
    const { data } = await supabase.from("projects").select("id, name").eq("customer_id", clientId);
    setProjects((data || []) as Project[]);
  };

  // Existing-task subtasks (create mode uses the react-hook-form field array above instead)
  const [existingSubtasks, setExistingSubtasks] = useState<Subtask[]>([]);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [editingSubTitle, setEditingSubTitle] = useState("");

  useEffect(() => {
    if (!task?.id) return;
    supabase.from("subtasks").select("*").eq("task_id", task.id).order("sort_order")
      .then(({ data }) => setExistingSubtasks(data || []));
  }, [task?.id]);

  const handleToggleSubtask = async (subtask: Subtask) => {
    setExistingSubtasks(prev => prev.map(s => s.id === subtask.id ? { ...s, completed: !s.completed } : s));
    await fetch("/api/subtasks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ id: subtask.id, completed: !subtask.completed, completed_at: !subtask.completed ? new Date().toISOString() : null }),
    });
  };

  const handleAddExistingSubtask = async () => {
    if (!newSubtaskTitle.trim() || !task?.id) return;
    setAddingSubtask(true);
    const res = await fetch("/api/subtasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ task_id: task.id, title: newSubtaskTitle.trim(), completed: false, sort_order: existingSubtasks.length }),
    });
    const json = await res.json();
    if (res.ok && json.data) { setExistingSubtasks(prev => [...prev, json.data]); setNewSubtaskTitle(""); }
    else toast.error("שגיאה בהוספת תת משימה");
    setAddingSubtask(false);
  };

  const handleSaveSubtaskTitle = async (subtaskId: string) => {
    const title = editingSubTitle.trim();
    setEditingSubId(null);
    if (!title) return;
    const res = await fetch("/api/subtasks", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ id: subtaskId, title }),
    });
    if (res.ok) setExistingSubtasks(prev => prev.map(s => s.id === subtaskId ? { ...s, title } : s));
    else toast.error("שגיאה בעדכון תת משימה");
  };

  const handleDeleteExistingSubtask = async (subtaskId: string) => {
    const res = await fetch(`/api/subtasks?id=${subtaskId}`, { method: "DELETE", headers: await authHeader() });
    if (res.ok) setExistingSubtasks(prev => prev.filter(s => s.id !== subtaskId));
    else toast.error("שגיאה במחיקת תת משימה");
  };

  const onSubmit = async (data: FormData) => {
    setLoading(true);
    try {
      // Shared fields — never include recurring columns unless used (avoids errors if DB migration not run)
      const sharedFields: Record<string, any> = {
        title:                    data.title,
        description:              data.description || null,
        customer_id:              data.customer_id,
        project_id:               data.project_id  || null,
        assigned_user_id:         data.assigned_user_id || null,
        priority:                 data.priority,
        status:                   data.status,
        due_date:                 data.due_date    || null,
        notes:                    data.notes       || null,
        notify_client_on_complete: data.notify_client_on_complete || false,
      };

      if (data.is_recurring) {
        const safeInterval = Number.isFinite(data.recurrence_interval) ? data.recurrence_interval : 1;
        const safeCount    = Number.isFinite(data.recurrence_end_count) ? data.recurrence_end_count : null;
        const safeMonthDay = Number.isFinite(data.recurrence_month_day) ? data.recurrence_month_day : null;
        Object.assign(sharedFields, {
          is_recurring:         true,
          recurrence_type:      data.recurrence_type,
          recurrence_interval:  safeInterval,
          recurrence_days:      data.recurrence_type === "weekly" ? (data.recurrence_days || []) : [],
          recurrence_month_day: data.recurrence_type === "monthly" ? safeMonthDay : null,
          recurrence_end_type:  data.recurrence_end_type,
          recurrence_end_date:  data.recurrence_end_type === "date" ? (data.recurrence_end_date || null) : null,
          recurrence_end_count: data.recurrence_end_type === "count" ? safeCount : null,
        });
      } else if (task?.is_recurring) {
        // Turn off recurrence if it was previously on
        sharedFields.is_recurring = false;
      }

      if (task?.id) {
        // PATCH: never overwrite created_by
        const res = await fetch("/api/tasks", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({ id: task.id, ...sharedFields }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || JSON.stringify(json));
      } else {
        // POST: set created_by only on creation
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await authHeader()) },
          body: JSON.stringify({ ...sharedFields, created_by: user?.id, subtasks: data.subtasks || [] }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || JSON.stringify(json));
      }

      toast.success(task ? "המשימה עודכנה" : "המשימה נוצרה");
      onSave();
      onClose();
    } catch (error: any) {
      toast.error(userMessage(error, "השמירה נכשלה"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{task ? "עריכת משימה" : "משימה חדשה"}</DialogTitle>
        </DialogHeader>

        <form className="px-6 pb-2 space-y-4">
          <div className="space-y-1.5">
            <Label>שם המשימה *</Label>
            <Input {...register("title")} placeholder="שם המשימה" />
            {errors.title && <p className="text-xs text-red-500">{errors.title.message}</p>}
          </div>

          <div className="space-y-1.5">
            <Label>תיאור</Label>
            <Textarea {...register("description")} placeholder="תיאור המשימה..." rows={3} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>לקוח *</Label>
              <Select value={watch("customer_id")} onValueChange={v => setValue("customer_id", v)}>
                <SelectTrigger>
                  <SelectValue placeholder="בחר לקוח" />
                </SelectTrigger>
                <SelectContent>
                  {clients.map(c => <SelectItem key={c.id} value={c.id}>{c.company_name}</SelectItem>)}
                </SelectContent>
              </Select>
              {errors.customer_id && <p className="text-xs text-red-500">{errors.customer_id.message}</p>}
            </div>

            <div className="space-y-1.5">
              <Label>פרויקט</Label>
              <Select value={watch("project_id") || ""} onValueChange={v => setValue("project_id", v)}>
                <SelectTrigger>
                  <SelectValue placeholder="בחר פרויקט (אופציונלי)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">ללא פרויקט</SelectItem>
                  {projects.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>עובד אחראי</Label>
              <Select value={watch("assigned_user_id") || ""} onValueChange={v => setValue("assigned_user_id", v)}>
                <SelectTrigger>
                  <SelectValue placeholder="בחר עובד" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">לא הוקצה</SelectItem>
                  {employees.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>תאריך יעד</Label>
              <Input {...register("due_date")} type="date" />
            </div>

            <div className="space-y-1.5">
              <Label>עדיפות</Label>
              <Select value={watch("priority")} onValueChange={v => setValue("priority", v as any)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="high">גבוהה</SelectItem>
                  <SelectItem value="medium">בינונית</SelectItem>
                  <SelectItem value="low">נמוכה</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>סטטוס</Label>
              <Select value={watch("status")} onValueChange={v => setValue("status", v as any)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">חדש</SelectItem>
                  <SelectItem value="in_progress">בטיפול</SelectItem>
                  <SelectItem value="pending">ממתין</SelectItem>
                  <SelectItem value="completed">הושלם</SelectItem>
                  <SelectItem value="cancelled">בוטל</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Subtasks */}
          {!task ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>תתי משימות</Label>
                <button
                  type="button"
                  onClick={() => append({ title: "" })}
                  className="text-xs text-[#4F7A5F] flex items-center gap-1 hover:underline"
                >
                  <Plus className="h-3 w-3" /> הוסף
                </button>
              </div>
              {fields.map((field, idx) => (
                <div key={field.id} className="flex gap-2 items-center">
                  <span className="text-[#9A9F94] text-sm">☐</span>
                  <Input {...register(`subtasks.${idx}.title`)} placeholder="תת משימה..." className="flex-1" />
                  <button type="button" onClick={() => remove(idx)} className="text-red-400 hover:text-red-600">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              <Label>תתי משימות</Label>
              {existingSubtasks.map(subtask => (
                <div key={subtask.id} className="flex items-center gap-2 group">
                  <button
                    type="button"
                    onClick={() => handleToggleSubtask(subtask)}
                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                      subtask.completed ? "bg-[#4F7A5F] border-[#4F7A5F]" : "border-[#D6D3C8] hover:border-[#4F7A5F]"
                    }`}
                  >
                    {subtask.completed && <Check className="h-3 w-3 text-white" />}
                  </button>
                  {editingSubId === subtask.id ? (
                    <Input
                      autoFocus
                      value={editingSubTitle}
                      onChange={e => setEditingSubTitle(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter") { e.preventDefault(); handleSaveSubtaskTitle(subtask.id); }
                        if (e.key === "Escape") setEditingSubId(null);
                      }}
                      onBlur={() => handleSaveSubtaskTitle(subtask.id)}
                      className="flex-1 h-8"
                    />
                  ) : (
                    <span
                      className={`flex-1 text-sm ${subtask.completed ? "line-through text-[#9A9F94]" : "text-[#3A433C]"}`}
                      onDoubleClick={() => { setEditingSubId(subtask.id); setEditingSubTitle(subtask.title); }}
                    >
                      {subtask.title}
                    </span>
                  )}
                  {editingSubId !== subtask.id && (
                    <button type="button" onClick={() => { setEditingSubId(subtask.id); setEditingSubTitle(subtask.title); }}
                      className="opacity-0 group-hover:opacity-100 text-[#9A9F94] hover:text-[#3A433C]">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button type="button" onClick={() => handleDeleteExistingSubtask(subtask.id)}
                    className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-600">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <div className="flex gap-2 items-center">
                <Input
                  value={newSubtaskTitle}
                  onChange={e => setNewSubtaskTitle(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleAddExistingSubtask(); } }}
                  placeholder="תת משימה חדשה..."
                  className="flex-1 h-8"
                />
                <button type="button" onClick={handleAddExistingSubtask} disabled={addingSubtask}
                  className="text-xs text-[#4F7A5F] flex items-center gap-1 hover:underline shrink-0">
                  <Plus className="h-3 w-3" /> הוסף
                </button>
              </div>
            </div>
          )}

          {/* Recurring task */}
          <div className="border border-[#E6E1D6] rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => { setShowRecurring(!showRecurring); setValue("is_recurring", !showRecurring); }}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-[#F5F5F0] transition-colors"
            >
              <span className="flex items-center gap-2 text-sm font-medium text-[#3A433C]">
                <RotateCcw className="h-4 w-4 text-[#4F7A5F]" /> משימה חוזרת
                {showRecurring && <span className="text-xs bg-[#4F7A5F] text-white px-1.5 py-0.5 rounded-full">פעיל</span>}
              </span>
              <ChevronDown className={`h-4 w-4 text-[#9A9F94] transition-transform ${showRecurring ? "rotate-180" : ""}`} />
            </button>

            {showRecurring && (
              <div className="px-4 pb-4 pt-2 space-y-3 border-t border-[#EFECE4] bg-[#F5F5F0]">
                {/* Frequency */}
                <div className="space-y-1.5">
                  <Label>תדירות</Label>
                  <Select value={watch("recurrence_type") || "weekly"} onValueChange={v => setValue("recurrence_type", v as any)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">יומי</SelectItem>
                      <SelectItem value="weekdays">ימי חול (ראשון עד חמישי)</SelectItem>
                      <SelectItem value="weekly">שבועי</SelectItem>
                      <SelectItem value="monthly">חודשי</SelectItem>
                      <SelectItem value="yearly">שנתי</SelectItem>
                      <SelectItem value="custom">מותאם אישית</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Interval: every N days / weeks / months / years */}
                {watch("recurrence_type") !== "weekdays" && (
                  <div className="flex items-center gap-2">
                    <Label className="whitespace-nowrap">כל</Label>
                    <Input type="number" min={1} max={365} className="w-20"
                      {...register("recurrence_interval", { valueAsNumber: true })} />
                    <span className="text-sm text-[#6B7268]">
                      {({ weekly: "שבועות", monthly: "חודשים", yearly: "שנים" } as Record<string, string>)[watch("recurrence_type") || ""] || "ימים"}
                    </span>
                  </div>
                )}

                {/* Days of week for weekly */}
                {watch("recurrence_type") === "weekly" && (
                  <div className="space-y-1.5">
                    <Label>ימים בשבוע</Label>
                    <div className="flex gap-1.5 flex-wrap">
                      {DAYS_HE.map(({ key, label }) => {
                        const days = watch("recurrence_days") || [];
                        const active = days.includes(key);
                        return (
                          <button key={key} type="button"
                            onClick={() => setValue("recurrence_days",
                              active ? days.filter(d => d !== key) : [...days, key]
                            )}
                            className={`w-9 h-9 rounded-full text-sm font-medium border transition-colors ${
                              active ? "bg-[#4F7A5F] text-white border-[#4F7A5F]" : "border-[#E6E1D6] text-[#3A433C] hover:border-[#4F7A5F]"
                            }`}
                          >{label}</button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Monthly day */}
                {watch("recurrence_type") === "monthly" && (
                  <div className="flex items-center gap-2">
                    <Label className="whitespace-nowrap">ביום</Label>
                    <Input type="number" min={1} max={31} className="w-20" placeholder="—"
                      {...register("recurrence_month_day", { setValueAs: v => (v === "" || v == null ? undefined : Number(v)) })} />
                    <span className="text-sm text-[#6B7268]">לחודש. ריק = היום של תאריך היעד. בחודש קצר: היום האחרון בחודש.</span>
                  </div>
                )}

                <p className="text-xs text-[#6B7268]">המשימה הבאה תיווצר אוטומטית בלילה, ביום שבו היא מגיעה.</p>

                {/* End condition */}
                <div className="space-y-1.5">
                  <Label>סיום חזרתיות</Label>
                  <Select value={watch("recurrence_end_type") || "never"} onValueChange={v => setValue("recurrence_end_type", v as any)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="never">ללא הגבלה</SelectItem>
                      <SelectItem value="date">עד תאריך</SelectItem>
                      <SelectItem value="count">מספר מופעים</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {watch("recurrence_end_type") === "date" && (
                  <div className="space-y-1.5">
                    <Label>תאריך סיום</Label>
                    <Input type="date" {...register("recurrence_end_date")} />
                  </div>
                )}
                {watch("recurrence_end_type") === "count" && (
                  <div className="flex items-center gap-2">
                    <Label className="whitespace-nowrap">מספר פעמים</Label>
                    <Input type="number" min={1} className="w-24"
                      {...register("recurrence_end_count", { valueAsNumber: true })} />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Notify client */}
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" {...register("notify_client_on_complete")} className="rounded" />
            <span className="text-sm text-[#3A433C]">שלח מייל ללקוח בעת השלמת המשימה</span>
          </label>

          <div className="space-y-1.5">
            <Label>הערות</Label>
            <Textarea {...register("notes")} placeholder="הערות נוספות..." rows={2} />
          </div>
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>ביטול</Button>
          <Button onClick={handleSubmit(onSubmit)} loading={loading}>
            {task ? "שמור שינויים" : "צור משימה"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
