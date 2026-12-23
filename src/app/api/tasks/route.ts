import { NextRequest, NextResponse } from "next/server";
import { apiError, dbError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser, AuthedUser } from "@/lib/supabase/authServer";
import { israelDateString } from "@/lib/utils";
import { sendMail } from "@/lib/mailer";
import { makeDeletionToken } from "@/lib/taskDeletionToken";
import { validateRecurrenceInput, SERVER_ONLY_TASK_FIELDS } from "@/lib/recurrence";

/** Drops fields a client must not set, and checks the recurrence fields. */
function cleanTaskInput(data: Record<string, unknown>): string | null {
  for (const k of SERVER_ONLY_TASK_FIELDS) delete data[k];
  return validateRecurrenceInput(data);
}

function admin(actorId?: string | null) {
  return adminClient(actorId);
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

    let q = admin(authedUser?.id)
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
    if (error) return await dbError(error, "api/tasks", 400);
    return NextResponse.json({ data });
  } catch (e: any) {
    return await apiError(e, "api/tasks");
  }
}

export async function POST(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { subtasks, ...taskData } = body;
    const invalid = cleanTaskInput(taskData);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
    // Never trust a client-supplied creator — always the verified caller.
    taskData.created_by = authedUser.id;

    const { data: task, error } = await admin(authedUser?.id)
      .from("tasks")
      .insert(taskData)
      .select()
      .single();

    if (error) return await dbError(error, "api/tasks", 400);

    if (subtasks?.length) {
      const rows = subtasks
        .filter((s: any) => s.title?.trim())
        .map((s: any, i: number) => ({ task_id: task.id, title: s.title, completed: false, sort_order: i }));
      if (rows.length > 0) await admin(authedUser?.id).from("subtasks").insert(rows);
    }

    return NextResponse.json({ data: task });
  } catch (e: any) {
    return await apiError(e, "api/tasks");
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const body = await req.json();
    const { id, ...taskData } = body;
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });
    const invalid = cleanTaskInput(taskData);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
    delete taskData.created_by;

    const db = admin(authedUser?.id);
    if (!(await canTouchTask(db, id, authedUser))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    // Postponing/changing the due date should trigger a fresh reminder on the new date.
    if ("due_date" in taskData) taskData.due_reminder_sent_at = null;

    const { error } = await db.from("tasks").update(taskData).eq("id", id);
    if (error) return await dbError(error, "api/tasks", 400);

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

    // Recurring tasks are created by the daily job (/api/cron/recurring-tasks), not on completion.

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return await apiError(e, "api/tasks");
  }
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
    const db = admin(authedUser?.id);
    if (!(await canTouchTask(db, id, authedUser))) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    // Delete subtasks first
    await db.from("subtasks").delete().eq("task_id", id);
    await db.from("time_entries").update({ task_id: null }).eq("task_id", id);
    const { error } = await db.from("tasks").delete().eq("id", id);
    if (error) return await dbError(error, "api/tasks", 400);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return await apiError(e, "api/tasks");
  }
}
