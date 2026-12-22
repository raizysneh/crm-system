import { NextRequest, NextResponse } from "next/server";
import { apiError, dbError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser } from "@/lib/supabase/authServer";

function admin(actorId?: string | null) {
  return adminClient(actorId);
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

    const db = admin(authedUser?.id);
    const { data: project } = await db
      .from("projects")
      .select("id, name, customer_id, status")
      .eq("id", id)
      .maybeSingle();
    if (!project) return NextResponse.json({ error: "הפרויקט לא נמצא" }, { status: 404 });

    const { error } = await db.from("projects").delete().eq("id", id);
    if (error) return await dbError(error, "api/projects", 400);

    // The delete is recorded in the audit log by the database trigger (migration_007).
    return NextResponse.json({ ok: true });
  } catch (e) {
    return apiError(e, "api/projects");
  }
}
