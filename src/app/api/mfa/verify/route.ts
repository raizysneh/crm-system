import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/supabase/authServer";
import { hashMfaCode, sameHash, MFA_MAX_ATTEMPTS } from "@/lib/mfa";

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

// Checks the emailed code; on success the current login session is unlocked.
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthedUser(req, { allowMfaPending: true });
    if (!user) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    if (!user.mfaPending || !user.sessionId) return NextResponse.json({ ok: true });

    const { code } = await req.json();
    const clean = String(code || "").replace(/\D/g, "");
    if (clean.length !== 6) return NextResponse.json({ error: "יש להקליד קוד בן 6 ספרות" }, { status: 400 });

    const db = admin();
    const { data: row } = await db
      .from("mfa_email_codes").select("*").eq("session_id", user.sessionId).maybeSingle();
    if (!row || row.user_id !== user.id) {
      return NextResponse.json({ error: "לא נשלח קוד, בקשו קוד חדש" }, { status: 400 });
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      return NextResponse.json({ error: "תוקף הקוד פג, בקשו קוד חדש" }, { status: 400 });
    }
    if (row.attempts >= MFA_MAX_ATTEMPTS) {
      return NextResponse.json({ error: "יותר מדי ניסיונות, בקשו קוד חדש" }, { status: 429 });
    }

    if (!sameHash(row.code_hash, hashMfaCode(user.sessionId, clean))) {
      await db.from("mfa_email_codes").update({ attempts: row.attempts + 1 }).eq("session_id", user.sessionId);
      const left = MFA_MAX_ATTEMPTS - row.attempts - 1;
      return NextResponse.json(
        { error: left > 0 ? `קוד שגוי, נותרו ${left} ניסיונות` : "קוד שגוי, בקשו קוד חדש" },
        { status: 400 }
      );
    }

    const { error } = await db.from("mfa_verified_sessions")
      .upsert({ session_id: user.sessionId, user_id: user.id });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await db.from("mfa_email_codes").delete().eq("session_id", user.sessionId);

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("[API mfa/verify]", e);
    return NextResponse.json({ error: "שגיאה באימות הקוד" }, { status: 500 });
  }
}
