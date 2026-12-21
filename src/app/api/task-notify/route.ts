import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { sendMail } from "@/lib/mailer";
import { getAuthedUser } from "@/lib/supabase/authServer";

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

export async function POST(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const { task_id } = await req.json();
    if (!task_id) return NextResponse.json({ error: "חסר task_id" }, { status: 400 });

    if (!process.env.RESEND_API_KEY && (!process.env.SMTP_USER || !process.env.SMTP_PASS)) {
      return NextResponse.json({ ok: true, skipped: true });
    }

    const db = admin();
    const { data: task, error } = await db
      .from("tasks")
      .select("*, customer:customers(company_name,email), assignee:users!assigned_user_id(full_name,email)")
      .eq("id", task_id)
      .single();

    if (error || !task) return NextResponse.json({ error: "משימה לא נמצאה" }, { status: 404 });

    const { data: subtasks } = await db.from("subtasks").select("title,completed").eq("task_id", task_id).order("sort_order");

    const customerEmail = (task.customer as any)?.email as string | undefined;
    const assigneeEmail = (task.assignee as any)?.email as string | undefined;
    if (!customerEmail && !assigneeEmail) return NextResponse.json({ ok: true, skipped: "no emails" });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

    const subtasksHTML = subtasks?.length ? `
        <div style="margin-top:16px;">
          <p style="color:#6B7268;font-size:13px;font-weight:600;margin-bottom:8px;">תתי משימות</p>
          <table style="width:100%;border-collapse:collapse;background:white;border-radius:8px;overflow:hidden;">
            ${subtasks.map((s,i) => `<tr style="${i<subtasks.length-1?'border-bottom:1px solid #EFECE4;':''}">
              <td style="padding:8px 16px;width:24px;">${s.completed ? '✅' : '⬜'}</td>
              <td style="padding:8px 16px 8px 0;font-size:13px;${s.completed?'color:#9A9F94;text-decoration:line-through;':'color:#3E4F44;'}">${s.title}</td>
            </tr>`).join("")}
          </table>
        </div>` : "";

    // Staff (assignee) can open the task in the app; the client portal has no
    // per-task page, so their email shows the subtasks inline instead of a
    // link that would just redirect them away.
    const buildHtml = (forStaff: boolean) => `
      <div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;">
        <h2 style="color:#4F7A5F;margin-bottom:8px;">✅ משימה הושלמה</h2>
        <h3 style="color:#24302A;margin-bottom:16px;">${task.title}</h3>
        <table style="width:100%;border-collapse:collapse;background:white;border-radius:8px;overflow:hidden;">
          ${(task.customer as any)?.company_name ? `<tr style="border-bottom:1px solid #EFECE4;"><td style="padding:10px 16px;color:#6B7268;width:100px;">לקוח</td><td style="padding:10px 16px;font-weight:600;">${(task.customer as any).company_name}</td></tr>` : ""}
          ${(task.assignee as any)?.full_name ? `<tr style="border-bottom:1px solid #EFECE4;"><td style="padding:10px 16px;color:#6B7268;">בוצע ע"י</td><td style="padding:10px 16px;">${(task.assignee as any).full_name}</td></tr>` : ""}
          ${task.due_date ? `<tr><td style="padding:10px 16px;color:#6B7268;">תאריך יעד</td><td style="padding:10px 16px;">${new Date(task.due_date).toLocaleDateString("he-IL")}</td></tr>` : ""}
        </table>
        ${task.description ? `<p style="margin-top:16px;color:#6B7268;font-size:14px;">${task.description}</p>` : ""}
        ${subtasksHTML}
        ${forStaff ? `<div style="margin-top:24px;text-align:center;">
          <a href="${appUrl}/tasks/${task.id}" style="background:#4F7A5F;color:white;padding:10px 24px;border-radius:8px;text-decoration:none;font-weight:600;">צפה במשימה</a>
        </div>` : ""}
        <p style="margin-top:20px;color:#9A9F94;font-size:12px;text-align:center;">מייל זה נשלח ממערכת CRM</p>
      </div>`;

    const subject = `✅ הושלמה: ${task.title}`;
    const sentTo: string[] = [];

    if (customerEmail) {
      await sendMail({ to: customerEmail, subject, html: buildHtml(false) });
      sentTo.push(customerEmail);
    }
    if (assigneeEmail && assigneeEmail !== customerEmail) {
      await sendMail({ to: assigneeEmail, subject, html: buildHtml(true) });
      sentTo.push(assigneeEmail);
    }

    return NextResponse.json({ ok: true, sent_to: sentTo });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
