import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { sendMail } from "@/lib/mailer";
import { getAuthedUser } from "@/lib/supabase/authServer";

function getAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

export async function GET(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

    const { data, error } = await getAdminClient().from("users").select("*").order("full_name");
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ data });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// 14 characters from an unambiguous alphabet, with a lowercase, an uppercase and a digit.
function randomPassword(): string {
  const lower = "abcdefghijkmnpqrstuvwxyz", upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", digits = "23456789";
  const all = lower + upper + digits;
  const bytes = crypto.getRandomValues(new Uint32Array(14));
  const chars = Array.from(bytes, b => all[b % all.length]);
  chars[0] = lower[bytes[0] % lower.length];
  chars[1] = upper[bytes[1] % upper.length];
  chars[2] = digits[bytes[2] % digits.length];
  return chars.sort(() => 0.5 - (crypto.getRandomValues(new Uint8Array(1))[0] / 255)).join("");
}

export async function POST(req: NextRequest) {
  try {
    // Only an admin may create users — there is no public self-registration.
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role !== "admin") {
      return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    }

    const body = await req.json();
    const { email, password, full_name, role, phone, can_delete_tasks } = body;
    const admin = getAdminClient();
    // No password given: a random one per user (never a shared fixed default).
    const initialPassword: string = password || randomPassword();

    // Check if the email already has a public.users row
    const { data: existingRow } = await admin.from("users").select("id").eq("email", email).maybeSingle();
    if (existingRow) {
      return NextResponse.json({ error: "משתמש עם מייל זה כבר קיים במערכת" }, { status: 400 });
    }

    // Try to create in Supabase Auth
    const { data: authData, error: authError } = await admin.auth.admin.createUser({
      email,
      password: initialPassword,
      email_confirm: true, // auto-confirm — no email verification needed
    });

    let authUserId: string;

    if (authError) {
      // If auth user already exists (from a previous failed attempt), recover it
      if (authError.message.includes("already been registered") || authError.message.includes("already registered")) {
        // Find existing auth user by listing and filtering
        const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
        const users = (list?.users ?? []) as { id: string; email?: string }[];
        const existing = users.find(u => u.email === email);
        if (!existing) return NextResponse.json({ error: authError.message }, { status: 400 });
        authUserId = existing.id;
        // Update password if provided
        if (password) {
          await admin.auth.admin.updateUserById(authUserId, { password });
        }
      } else {
        return NextResponse.json({ error: authError.message }, { status: 400 });
      }
    } else {
      authUserId = authData.user.id;
    }

    // Insert into public.users — only an authenticated admin may choose the role
    const { error: dbError } = await admin.from("users").insert({
      id: authUserId,
      full_name,
      email,
      role: role || "employee",
      phone: phone || null,
      status: "active",
      can_delete_tasks: !!can_delete_tasks,
    });

    if (dbError) {
      // Only rollback if we just created the auth user (not recovered)
      if (!authError) await admin.auth.admin.deleteUser(authUserId);
      return NextResponse.json({ error: dbError.message }, { status: 400 });
    }

    // Send welcome email with login credentials (non-fatal)
    let emailError: string | null = null;
    try {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
      const usedPassword = initialPassword;
      await sendMail({
        to: email,
        subject: "ברוכים הבאים למערכת CRM – פרטי כניסה",
        html: `
          <div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="display:inline-flex;align-items:center;justify-content:center;width:64px;height:64px;background:#4F7A5F;border-radius:16px;margin-bottom:12px;">
                <span style="color:white;font-size:28px;">🏢</span>
              </div>
              <h1 style="color:#24302A;margin:0;font-size:22px;">ברוכים הבאים למערכת CRM</h1>
            </div>
            <p style="color:#3A433C;text-align:center;">שלום ${full_name}, נוצר עבורך חשבון במערכת הניהול.</p>
            <div style="background:white;border:1px solid #E6E1D6;border-radius:10px;padding:20px;margin:20px 0;">
              <p style="margin:0 0 10px;color:#3A433C;font-weight:600;">פרטי כניסה:</p>
              <p style="margin:4px 0;color:#3A433C;">📧 <strong>מייל:</strong> ${email}</p>
              <p style="margin:4px 0;color:#3A433C;">🔑 <strong>סיסמה:</strong> ${usedPassword}</p>
            </div>
            <div style="margin:28px 0;text-align:center;">
              <a href="${appUrl}/login" style="background:#4F7A5F;color:white;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">כניסה למערכת</a>
            </div>
            <p style="color:#9A9F94;font-size:12px;text-align:center;">מומלץ לשנות את הסיסמה לאחר הכניסה הראשונה.</p>
            <hr style="border:none;border-top:1px solid #EFECE4;margin:20px 0;" />
            <p style="color:#9A9F94;font-size:11px;text-align:center;">מייל זה נשלח ממערכת CRM</p>
          </div>`,
      });
    } catch (mailErr: any) {
      console.warn("Failed to send welcome email:", mailErr);
      emailError = mailErr?.message || "שגיאת מייל לא ידועה";
    }

    return NextResponse.json({ ok: true, emailError });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role !== "admin") {
      return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    }

    const body = await req.json();
    const { id, full_name, role, phone, password, send_invite, email, status, can_delete_tasks, two_factor_enabled } = body;
    const admin = getAdminClient();

    if (send_invite && email) {
      // Generate magic invite link
      const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
        type: "invite",
        email,
        options: { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/login` },
      });
      if (linkErr) return NextResponse.json({ error: linkErr.message }, { status: 400 });

      const inviteUrl = (linkData as any)?.properties?.action_link || "";
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

      await sendMail({
        to: email,
        subject: "הוזמנת למערכת CRM",
        html: `
          <div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;">
            <div style="text-align:center;margin-bottom:24px;">
              <div style="display:inline-flex;align-items:center;justify-content:center;width:64px;height:64px;background:#4F7A5F;border-radius:16px;margin-bottom:12px;">
                <span style="color:white;font-size:28px;">🏢</span>
              </div>
              <h1 style="color:#24302A;margin:0;font-size:22px;">ברוכים הבאים למערכת CRM</h1>
            </div>
            <p style="color:#3A433C;text-align:center;">הוזמנת להצטרף למערכת הניהול שלנו.</p>
            <div style="margin:28px 0;text-align:center;">
              <a href="${inviteUrl}" style="background:#4F7A5F;color:white;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;">הגדר סיסמה והצטרף</a>
            </div>
            <p style="color:#9A9F94;font-size:12px;text-align:center;">הקישור בתוקף ל-24 שעות.<br/>אם לא ביקשת הזמנה זו, ניתן להתעלם ממייל זה.</p>
            <hr style="border:none;border-top:1px solid #EFECE4;margin:20px 0;" />
            <p style="color:#9A9F94;font-size:11px;text-align:center;">מייל זה נשלח ממערכת CRM</p>
          </div>`,
      });
      return NextResponse.json({ ok: true });
    }

    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    const updateData: any = { full_name, role, phone: phone || null };
    if (status !== undefined) updateData.status = status;
    if (can_delete_tasks !== undefined) updateData.can_delete_tasks = !!can_delete_tasks;
    // Two-factor login by email: only an admin can turn it on or off (this route is admin-only).
    if (two_factor_enabled !== undefined) updateData.two_factor_enabled = !!two_factor_enabled;
    const { error: dbError } = await admin.from("users").update(updateData).eq("id", id);

    if (dbError) return NextResponse.json({ error: dbError.message }, { status: 400 });

    // An admin turning it on for themselves keeps the session they are using now.
    if (two_factor_enabled && id === authedUser.id && authedUser.sessionId) {
      await admin.from("mfa_verified_sessions").upsert({ session_id: authedUser.sessionId, user_id: id });
    }

    if (password) {
      const { error } = await admin.auth.admin.updateUserById(id, { password });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role !== "admin") {
      return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    const hard = searchParams.get("hard") === "true";
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    if (hard) {
      // Permanent delete — removes the auth account; public.users and any
      // owned time_entries cascade-delete with it (see schema.sql FKs).
      const { error } = await getAdminClient().auth.admin.deleteUser(id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    await getAdminClient().from("users").update({ status: "inactive" }).eq("id", id);
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
