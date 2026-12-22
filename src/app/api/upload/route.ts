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

// Only these storage buckets may be written through this route.
const ALLOWED_BUCKETS = new Set(["attachments", "documents"]);
const MAX_BYTES = 25 * 1024 * 1024; // 25 MB

// Files a browser could run as code if opened from the storage URL.
const BLOCKED_EXT = /\.(html?|xhtml|svg|js|mjs|cjs|php|exe|bat|cmd|ps1|sh|msi|jar|vbs|scr|com)$/i;
const BLOCKED_TYPE = /(html|javascript|svg|x-msdownload|x-sh|x-php)/i;

// Keeps a client-supplied path inside its folder: no "..", no leading "/",
// only safe characters (Hebrew letters allowed for file names).
function safePath(raw: string): string | null {
  const parts = raw.replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.some(p => p === "." || p === "..")) return null;
  const clean = parts.map(p => p.replace(/[^\w.\-\u0590-\u05FF ]/g, "_").slice(0, 120));
  return clean.join("/");
}

export async function POST(req: NextRequest) {
  try {
    const authedUser = await getAuthedUser(req);
    if (!authedUser) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

    const form = await req.formData();
    const file = form.get("file") as File | null;
    const bucket = (form.get("bucket") as string) || "attachments";
    const rawPath = form.get("path") as string | null;

    if (!file) return NextResponse.json({ error: "לא נבחר קובץ" }, { status: 400 });
    if (!rawPath) return NextResponse.json({ error: "חסר path" }, { status: 400 });
    if (!ALLOWED_BUCKETS.has(bucket)) return NextResponse.json({ error: "יעד העלאה לא מורשה" }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "הקובץ גדול מדי (עד 25MB)" }, { status: 413 });
    if (BLOCKED_EXT.test(file.name) || BLOCKED_EXT.test(rawPath) || BLOCKED_TYPE.test(file.type || "")) {
      return NextResponse.json({ error: "סוג קובץ זה אינו מורשה להעלאה" }, { status: 415 });
    }

    const path = safePath(rawPath);
    if (!path) return NextResponse.json({ error: "נתיב קובץ לא תקין" }, { status: 400 });

    const buffer = Buffer.from(await file.arrayBuffer());
    const sb = admin();

    // Create an allowed bucket on first use.
    const { data: buckets } = await sb.storage.listBuckets();
    if (!buckets?.some(b => b.name === bucket)) {
      const { error: bucketErr } = await sb.storage.createBucket(bucket, { public: true });
      if (bucketErr && !bucketErr.message.includes("already exists")) {
        return NextResponse.json({ error: `שגיאה ביצירת bucket: ${bucketErr.message}` }, { status: 500 });
      }
    }

    const { error } = await sb.storage.from(bucket).upload(path, buffer, {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const { data: urlData } = sb.storage.from(bucket).getPublicUrl(path);
    return NextResponse.json({ url: urlData.publicUrl });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "שגיאה" }, { status: 500 });
  }
}
