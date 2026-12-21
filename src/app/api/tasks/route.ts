import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { getAuthedUser, AuthedUser } from "@/lib/supabase/authServer";
import { israelDateString } from "@/lib/utils";
import { sendMail } from "@/lib/mailer";
import { makeDeletionToken } from "@/lib/taskDeletionToken";

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

// Employees may only touch tasks they created or are assigned to; admins get full access.
async function canTouchTask(db: ReturnType<typeof admin>, taskId: string, authedUser: AuthedUser) {
  if (authedUser.role === "admin") return true;
  const { data } = await db.from("tasks").select("assigned_user_id, created_by").eq("id", taskId).single();
  return !!data && (data.assigned_user_id === authedUser.id || data.created_by === authedUser.id);
}

export async function GET(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const { searchParams } = new URL(req.url);
    const requestedUserId = searchParams.get("user_id");
    const status     = searchParams.get("status");
    const priority   = searchParams.get("priority");
    const custId     = searchParams.get("customer_id");
    const hideFuture = searchParams.get("hide_future") === "true";

    let q = admin()
      .from("tasks")
      .select(`*, customer:customers(id,company_name,logo_url), project:projects(id,name), assigned_user:users!assigned_user_id(id,full_name), subtasks(id,completed)`)
      .order("created_at", { ascending: false });

    // Employees can never see anyone else's tasks, regardless of what's requested.
    const userId = authedUser.role === "admin" ? requestedUserId : authedUser.id;
    if (userId) q = q.eq("assigned_user_id", userId);
    if (status)   q = q.eq("status", status);
    else if (searchParams.get("exclude_completed") === "true") q = q.neq("status", "completed");
    if (priority) q = q.eq("priority", priority);
    if (custId)   q = q.eq("customer_id", custId);
    // Hide tasks with a future due date — show only today/overdue/no-date
    if (hideFuture) {
      const today = israelDateString();
      q = q.or(`due_date.is.null,due_date.lte.${today}`);
    }

    const { data, error } = await q;
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ data });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { subtasks, ...taskData } = body;
    // Never trust a client-supplied creator — always the verified caller.
    taskData.created_by = authedUser.id;

    const { data: task, error } = await admin()
      .from("tasks")
      .insert(taskData)
      .select()
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    if (subtasks?.length) {
      const rows = subtasks
        .filter((s: any) => s.title?.trim())
        .map((s: any, i: number) => ({ task_id: task.id, title: s.title, completed: false, sort_order: i }));
      if (rows.length > 0) await admin().from("subtasks").insert(rows);
    }

    return NextResponse.json({ data: task });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { id, ...taskData } = body;
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    const db = admin();
    if (!(await canTouchTask(db, id, authedUser))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    // Postponing/changing the due date should trigger a fresh reminder on the new date.
    if ("due_date" in taskData) taskData.due_reminder_sent_at = null;

    const { error } = await db.from("tasks").update(taskData).eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // Notify every admin when an employee requests a task be deleted
    if (taskData.pending_deletion === true) {
      const [{ data: task }, { data: admins }] = await Promise.all([
        db.from("tasks").select("title").eq("id", id).single(),
        db.from("users").select("id, email").eq("role", "admin").eq("status", "active"),
      ]);
      if (task && admins?.length) {
        const { error: notifErr } = await db.from("notifications").insert(
          admins.map(a => ({
            user_id: a.id,
            type: "task",
            title: "בקשת מחיקת משימה",
            message: `בקשה למחוק את המשימה "${task.title}"`,
            is_read: false,
          }))
        );
        if (notifErr) console.warn("[tasks] deletion-request notification insert failed:", notifErr.message);

        const emails = admins.map(a => a.email).filter(Boolean);
        if (emails.length) {
          const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
          const link = `${appUrl}/task-deletion?id=${id}&token=${makeDeletionToken(id)}`;
          sendMail({
            to: emails,
            subject: `בקשת מחיקת משימה: ${task.title}`,
            html: `
              <div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;">
                <h2 style="color:#24302A;margin-bottom:8px;">בקשת מחיקת משימה</h2>
                <p style="color:#3A433C;">התקבלה בקשה למחוק את המשימה:</p>
                <p style="font-weight:600;color:#24302A;background:white;border:1px solid #E6E1D6;border-radius:8px;padding:12px 16px;">${task.title}</p>
                <div style="margin:24px 0;text-align:center;">
                  <a href="${link}" style="background:#4F7A5F;color:white;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;">לצפייה ואישור/דחייה</a>
                </div>
                <p style="color:#9A9F94;font-size:12px;text-align:center;">מייל זה נשלח ממערכת CRM</p>
              </div>`,
          }).catch(err => console.warn("[tasks] deletion-request email failed:", err));
        }
      }
    }

    // Notifications and recurring logic on status change
    if (taskData.status) {
      const { data: task } = await db.from("tasks").select("*").eq("id", id).single();

      // Notify assigned user on status change (if not the one changing it)
      if (task?.assigned_user_id && taskData.status === "completed") {
        const { error: e1 } = await db.from("notifications").insert({
          user_id: task.assigned_user_id,
          type: "task",
          title: "משימה הושלמה",
          message: `המשימה "${task.title}" סומנה כהושלמה`,
          is_read: false,
        });
        if (e1) console.warn("[tasks] status-change notification insert failed:", e1.message);
      }

      // Notify creator when assigned user updates status
      if (task?.created_by && task.created_by !== task.assigned_user_id) {
        const { error: e2 } = await db.from("notifications").insert({
          user_id: task.created_by,
          type: "task",
          title: taskData.status === "completed" ? "משימה הושלמה" : "עדכון משימה",
          message: `"${task.title}" עודכנה לסטטוס: ${taskData.status}`,
          is_read: false,
        });
        if (e2) console.warn("[tasks] status-change notification insert failed:", e2.message);
      }
    }

    // If marking a recurring task as completed, create the next occurrence
    if (taskData.status === "completed") {
      const { data: task } = await db.from("tasks").select("*").eq("id", id).single();
      // due_date is optional — tasks with none (e.g. a daily checklist with
      // no specific due date) still recur, anchored on today instead.
      if (task?.is_recurring) {
        const nextDate = computeNextDate(task);
        if (nextDate) {
          // Check end condition
          let shouldCreate = true;
          if (task.recurrence_end_type === "date" && task.recurrence_end_date) {
            shouldCreate = nextDate <= new Date(task.recurrence_end_date);
          }
          // "count" end type would need a counter stored on the task — skip for now
          if (shouldCreate) {
            const { id: _id, created_at, updated_at, status, ...rest } = task;
            const { data: nextTask, error: recurErr } = await db.from("tasks").insert({
              ...rest,
              status: "new",
              due_date: nextDate.toISOString().split("T")[0],
              recurrence_parent_id: task.recurrence_parent_id || task.id,
            }).select().single();
            if (recurErr) console.error("[tasks] failed to create next recurrence:", recurErr.message);
            else if (nextTask) {
              const { data: oldSubtasks } = await db.from("subtasks").select("title, sort_order").eq("task_id", id).order("sort_order");
              if (oldSubtasks?.length) {
                const { error: subErr } = await db.from("subtasks").insert(
                  oldSubtasks.map(s => ({ task_id: nextTask.id, title: s.title, completed: false, sort_order: s.sort_order }))
                );
                if (subErr) console.error("[tasks] failed to copy subtasks to next recurrence:", subErr.message);
              }
            }
          }
        }
      }
    }

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

function computeNextDate(task: any): Date | null {
  const current = task.due_date ? new Date(task.due_date) : new Date();
  const type     = task.recurrence_type;
  const interval = task.recurrence_interval || 1;

  if (type === "daily" || type === "custom") {
    current.setDate(current.getDate() + interval);
    return current;
  }

  if (type === "weekly") {
    if (task.recurrence_days?.length) {
      // Find next matching day of week after current
      const dayMap: Record<string, number> = { sun:0, mon:1, tue:2, wed:3, thu:4, fri:5, sat:6 };
      const activeDays = task.recurrence_days.map((d: string) => dayMap[d]).sort((a: number, b: number) => a - b);
      const today = current.getDay();
      const next = activeDays.find((d: number) => d > today);
      if (next !== undefined) {
        current.setDate(current.getDate() + (next - today));
      } else {
        // Roll to next week's first day
        current.setDate(current.getDate() + (7 - today + activeDays[0]));
      }
      return current;
    }
    current.setDate(current.getDate() + 7 * interval);
    return current;
  }

  if (type === "monthly") {
    current.setMonth(current.getMonth() + interval);
    return current;
  }

  if (type === "yearly") {
    current.setFullYear(current.getFullYear() + 1);
    return current;
  }

  return null;
}

export async function DELETE(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    // Non-admins need the per-employee can_delete_tasks permission to delete
    // directly — otherwise they can only request deletion (PATCH pending_deletion),
    // which still requires an admin to actually remove the task.
    if (authedUser.role !== "admin" && !authedUser.can_delete_tasks) {
      return NextResponse.json({ error: "אין לך הרשאה למחיקה ישירה — יש לשלוח בקשת מחיקה למנהל" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });
    const db = admin();
    if (!(await canTouchTask(db, id, authedUser))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    // Delete subtasks first
    await db.from("subtasks").delete().eq("task_id", id);
    await db.from("time_entries").update({ task_id: null }).eq("task_id", id);
    const { error } = await db.from("tasks").delete().eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
