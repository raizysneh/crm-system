import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { randomInt } from "crypto";
import { getAuthedUser } from "@/lib/supabase/authServer";
import { sendMail } from "@/lib/mailer";
import { hashMfaCode, MFA_CODE_TTL_MS, MFA_RESEND_WAIT_MS } from "@/lib/mfa";

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

// Emails a 6-digit login code for the caller's current session.
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req, { allowMfaPending: true });
    if (!user) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    if (!user.mfaPending || !user.sessionId) return NextResponse.json({ ok: true, alreadyVerified: true });

    const db = admin();
    const { data: existing } = await db
      .from("mfa_email_codes").select("sent_at").eq("session_id", user.sessionId).maybeSingle();
    if (existing && Date.now() - new Date(existing.sent_at).getTime() < MFA_RESEND_WAIT_MS) {
      return NextResponse.json({ error: "קוד כבר נשלח, אפשר לבקש קוד חדש בעוד דקה" }, { status: 429 });
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const { error } = await db.from("mfa_email_codes").upsert({
      session_id: user.sessionId,
      user_id: user.id,
      code_hash: hashMfaCode(user.sessionId, code),
      expires_at: new Date(Date.now() + MFA_CODE_TTL_MS).toISOString(),
      attempts: 0,
      sent_at: new Date().toISOString(),
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await sendMail({
      to: user.email,
      subject: `קוד הכניסה שלך: ${code}`,
      html: `
        <div dir="rtl" style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;text-align:center;">
          <h2 style="color:#24302A;margin:0 0 12px;">קוד כניסה למערכת CRM</h2>
          <p style="color:#3A433C;margin:0 0 20px;">הקלידו את הקוד במסך הכניסה:</p>
          <div style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#4F7A5F;background:#fff;border-radius:10px;padding:16px;direction:ltr;">${code}</div>
          <p style="color:#9A9F94;font-size:12px;margin-top:20px;">הקוד בתוקף ל-10 דקות.<br/>אם לא ניסיתם להיכנס, מומלץ להחליף סיסמה.</p>
        </div>`,
    });

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("[API mfa/send]", e);
    return NextResponse.json({ error: "שליחת הקוד נכשלה" }, { status: 500 });
  }
}
