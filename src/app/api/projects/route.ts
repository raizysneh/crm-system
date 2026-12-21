import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { getAuthedUser } from "@/lib/supabase/authServer";

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

// DELETE /api/projects?id=...  (admins only)
// Removes the project itself. Its tasks, time entries and documents are kept:
// the database detaches them (project_id → NULL, "ON DELETE SET NULL"), so no
// logged hours or work history are lost.
export async function DELETE(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser || authedUser.role !== "admin") {
      return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
    }

    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "חסר id" }, { status: 400 });

    const db = admin();
    const { data: project } = await db
      .from("projects")
      .select("id, name, customer_id, status")
      .eq("id", id)
      .maybeSingle();
    if (!project) return NextResponse.json({ error: "הפרויקט לא נמצא" }, { status: 404 });

    const { error } = await db.from("projects").delete().eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // Audit trail (best effort: a logging failure must not undo a finished delete).
    await db.from("audit_logs").insert({
      user_id: authedUser.id,
      action: "delete",
      entity_type: "project",
      entity_id: id,
      old_value: project,
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "שגיאה" }, { status: 500 });
  }
}
