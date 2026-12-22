import "server-only";
import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { sendMail } from "@/lib/mailer";
import { errorFingerprint, friendlyMessage, logMessage, safeContext } from "@/lib/errorText";

export type Severity = "warning" | "error" | "critical";

const NOTIFY_EVERY_MS = 60 * 60 * 1000;      // same error -> in-app notification at most once an hour
const EMAIL_EVERY_MS  = 6 * 60 * 60 * 1000;  // same critical error -> email at most every 6 hours

interface LogErrorOptions {
  /** Where it happened, e.g. "api/tasks", "cron/daily", "mail". */
  source: string;
  error: unknown;
  /** warning: logged only · error: + admin notification · critical: + email to admins */
  severity?: Severity;
  userId?: string | null;
  /** Small, non-sensitive details (ids, counts). Passwords/keys/file contents are dropped. */
  context?: Record<string, unknown>;
}

/**
 * Records a server error in the audit log and alerts admins.
 * Never throws: a failure here must not break the user's action.
 */
export async function logError(opts: LogErrorOptions): Promise<void> {
  const severity = opts.severity ?? "error";
  const message = logMessage(opts.error);
  const fingerprint = errorFingerprint(opts.source, message);
  console.error(`[${opts.source}] ${severity}: ${message}`);

  try {
    const db = adminClient();
    await db.from("audit_logs").insert({
      user_id: opts.userId ?? null,
      action: "error",
      entity_type: "system",
      severity,
      source: opts.source,
      message,
      fingerprint,
      new_value: safeContext(opts.context),
    });

    if (severity === "warning") return;

    // Throttle: one notification an hour, one email every 6 hours, per error.
    const now = Date.now();
    const { data: alert } = await db.from("error_alerts").select("*").eq("fingerprint", fingerprint).maybeSingle();
    const notify = !alert?.last_notified_at || now - new Date(alert.last_notified_at).getTime() > NOTIFY_EVERY_MS;
    const email = severity === "critical" &&
      (!alert?.last_emailed_at || now - new Date(alert.last_emailed_at).getTime() > EMAIL_EVERY_MS);

    await db.from("error_alerts").upsert({
      fingerprint,
      occurrences: (alert?.occurrences ?? 0) + 1,
      last_seen_at: new Date(now).toISOString(),
      last_notified_at: notify ? new Date(now).toISOString() : alert?.last_notified_at ?? null,
      last_emailed_at: email ? new Date(now).toISOString() : alert?.last_emailed_at ?? null,
    });
    if (!notify && !email) return;

    const { data: admins } = await db.from("users").select("id, email").eq("role", "admin").eq("status", "active");
    if (!admins?.length) return;

    if (notify) {
      await db.from("notifications").insert(admins.map(a => ({
        user_id: a.id,
        type: "system",
        title: severity === "critical" ? "תקלה חמורה במערכת" : "תקלה במערכת",
        message: `${opts.source}: ${message.slice(0, 160)}`,
        link: "/audit",
        is_read: false,
      })));
    }

    if (email) {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
      await sendMail({
        to: admins.map(a => a.email).filter(Boolean),
        subject: "תקלה חמורה במערכת ה-CRM",
        html: `<div dir="rtl" style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;background:#F5F5F0;border-radius:12px;">
          <h2 style="color:#dc2626;margin:0 0 12px;">תקלה חמורה במערכת</h2>
          <p style="color:#3A433C;margin:0 0 8px;">מקור: <b>${escapeHtml(opts.source)}</b></p>
          <p style="color:#3A433C;margin:0 0 16px;">${escapeHtml(message.slice(0, 300))}</p>
          ${appUrl ? `<a href="${appUrl}/audit" style="background:#4F7A5F;color:white;padding:10px 24px;border-radius:8px;text-decoration:none;">ליומן הפעולות</a>` : ""}
          <p style="color:#9A9F94;font-size:12px;margin-top:20px;">על אותה תקלה יישלח מייל לכל היותר פעם ב-6 שעות.</p>
        </div>`,
      }, { skipErrorLog: true });
    }
  } catch (inner) {
    console.error("[logError] could not record the error:", logMessage(inner));
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/** Unexpected exception in a route: log it, answer the user in plain Hebrew (500). */
export async function apiError(err: unknown, source: string, userId?: string | null) {
  await logError({ source, error: err, severity: "error", userId });
  return NextResponse.json({ error: friendlyMessage(err) }, { status: 500 });
}

/**
 * A database/auth call returned an error: usually bad input or a rule, so it is
 * logged as a warning (no alert) and the user gets a clear Hebrew message.
 */
export async function dbError(err: unknown, source: string, status = 400, userId?: string | null) {
  await logError({ source, error: err, severity: status >= 500 ? "error" : "warning", userId });
  return NextResponse.json({ error: friendlyMessage(err) }, { status });
}
