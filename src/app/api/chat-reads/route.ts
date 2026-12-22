import { NextRequest, NextResponse } from "next/server";
import { apiError, dbError } from "@/lib/errors";
import { adminClient } from "@/lib/supabase/admin";
import { getAuthedUser } from "@/lib/supabase/authServer";

function admin(actorId?: string | null) {
  return adminClient(actorId);
}

// POST — mark all messages in a conversation as read for the caller
export async function POST(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    if (authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const { conversation_id } = await req.json();
    if (!conversation_id) return NextResponse.json({ error: "חסרים פרמטרים" }, { status: 400 });
    const user_id = authedUser.id;

    // Get all message IDs in this conversation (not sent by this user)
    const { data: msgs } = await admin(authedUser?.id)
      .from("chat_messages")
      .select("id")
      .eq("conversation_id", conversation_id)
      .neq("sender_id", user_id);

    if (!msgs?.length) return NextResponse.json({ ok: true });

    // Upsert read records (ignore duplicates)
    const { error: upsertErr } = await admin(authedUser?.id)
      .from("chat_message_reads")
      .upsert(
        msgs.map(m => ({ message_id: m.id, user_id })),
        { onConflict: "message_id,user_id", ignoreDuplicates: true }
      );
    if (upsertErr) {
      console.error("[chat-reads] upsert failed:", upsertErr.message);
      return await dbError(upsertErr, "api/chat-reads", 500);
    }

    return NextResponse.json({ ok: true, marked: msgs.length });
  } catch (e: any) {
    return await apiError(e, "api/chat-reads");
  }
}

// GET — get read receipts for given message IDs
export async function GET(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
    if (authedUser.role === "client") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

    const ids = req.nextUrl.searchParams.get("ids");
    if (!ids) return NextResponse.json({ data: [] });

    const messageIds = ids.split(",").filter(Boolean);
    const { data, error } = await admin(authedUser?.id)
      .from("chat_message_reads")
      .select("message_id, user_id")
      .in("message_id", messageIds);

    if (error) return await dbError(error, "api/chat-reads", 400);
    return NextResponse.json({ data });
  } catch (e: any) {
    return await apiError(e, "api/chat-reads");
  }
}
