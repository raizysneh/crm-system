import { Resend } from "resend";
import nodemailer from "nodemailer";

// Prefer Resend (just an API key, no SMTP setup needed)
// Fallback to nodemailer SMTP if SMTP_USER/SMTP_PASS are set

export const FROM_EMAIL =
  process.env.SMTP_FROM ||
  process.env.SMTP_USER ||
  "onboarding@resend.dev"; // Resend sandbox sender (works without domain verification)

interface MailOptions {
  to: string | string[];
  subject: string;
  html: string;
}

/**
 * Sends an email. A failure is recorded in the error log (without the email's
 * content) and then thrown, so the caller still decides what to do.
 * skipErrorLog is for the error logger's own alert emails (no loops).
 */
export async function sendMail(opts: MailOptions, meta: { skipErrorLog?: boolean } = {}) {
  try {
    await deliver(opts);
  } catch (err) {
    if (!meta.skipErrorLog) {
      // Loaded lazily: errors.ts itself sends mail through this module.
      const { logError } = await import("@/lib/errors");
      await logError({
        source: "mail",
        error: err,
        severity: "error",
        context: { recipients: Array.isArray(opts.to) ? opts.to.length : 1 },
      });
    }
    throw err;
  }
}

async function deliver(opts: MailOptions) {
  const toList = Array.isArray(opts.to) ? opts.to : [opts.to];

  // ── Resend (preferred) ──────────────────────────────────────
  if (process.env.RESEND_API_KEY) {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: `מערכת CRM <${FROM_EMAIL}>`,
      to: toList,
      subject: opts.subject,
      html: opts.html,
    });
    if (error) throw new Error(error.message);
    return;
  }

  // ── Nodemailer SMTP (fallback) ──────────────────────────────
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const transport = nodemailer.createTransport({
      host:   process.env.SMTP_HOST   || "smtp.gmail.com",
      port:   Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === "true",
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    await transport.sendMail({
      from: `"מערכת CRM" <${FROM_EMAIL}>`,
      to: toList.join(", "),
      subject: opts.subject,
      html: opts.html,
    });
    return;
  }

  throw new Error("לא הוגדר שירות מייל. הוסף RESEND_API_KEY ל-.env.local");
}
