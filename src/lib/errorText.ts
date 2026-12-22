// Pure helpers (no server or browser APIs) so they can be unit-tested and used anywhere.

export const GENERIC_ERROR = "אירעה תקלה. נסו שוב, ואם זה חוזר פנו למנהל המערכת.";

interface ErrorLike { code?: string; message?: string; status?: number }

/** A short, non-technical Hebrew message for the user. Never includes raw error text. */
export function friendlyMessage(err: unknown): string {
  const e = (err ?? {}) as ErrorLike;
  const code = String(e.code ?? "");
  const msg = String(e.message ?? "").toLowerCase();

  if (code === "23505" || msg.includes("duplicate key")) return "הפריט הזה כבר קיים במערכת.";
  if (code === "23503") return "לא ניתן לבצע את הפעולה כי היא קשורה לפריט אחר שחסר או בשימוש.";
  if (code === "23502" || code === "22P02" || code === "23514" || code === "22007" || code === "22008")
    return "חלק מהנתונים חסרים או לא תקינים. בדקו את השדות ונסו שוב.";
  if (code === "42501" || code === "PGRST301" || msg.includes("permission denied") || msg.includes("row-level security"))
    return "אין לך הרשאה לבצע את הפעולה הזו.";
  if (code === "PGRST116") return "הפריט לא נמצא. ייתכן שנמחק.";
  if (msg.includes("already been registered") || msg.includes("already registered") || code === "email_exists")
    return "כתובת המייל כבר רשומה במערכת.";
  if (msg.includes("password") && (msg.includes("short") || msg.includes("weak") || msg.includes("at least")))
    return "הסיסמה קצרה או חלשה מדי.";
  if (msg.includes("invalid email") || code === "email_address_invalid") return "כתובת המייל לא תקינה.";
  if (msg.includes("fetch failed") || msg.includes("failed to fetch") || msg.includes("load failed") || msg.includes("network") || msg.includes("timeout") || msg.includes("econn"))
    return "אין כרגע חיבור לשרת. נסו שוב בעוד רגע.";
  return GENERIC_ERROR;
}

const SECRET_PATTERNS: RegExp[] = [
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWTs
  /\bsb_(secret|publishable)_[A-Za-z0-9_-]+/g,                       // Supabase keys
  /\bre_[A-Za-z0-9]{16,}/g,                                          // Resend keys
  /\bxkeysib-[A-Za-z0-9-]+/g,                                        // Brevo API keys
  /\bxsmtpsib-[A-Za-z0-9-]+/g,                                       // Brevo SMTP keys
  /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /((?:password|passwd|pass|secret|token|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

/** Removes keys, tokens and passwords from text before it is logged. */
export function scrubSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (_m, g1) => (typeof g1 === "string" && /bearer|password|pass|secret|token|key|authorization/i.test(g1) ? `${g1}[הוסתר]` : "[הוסתר]"));
  }
  return out;
}

/** Error message for the log: scrubbed and capped. */
export function logMessage(err: unknown, max = 1000): string {
  let raw: string;
  if (err instanceof Error) raw = err.message;
  else if (typeof err === "string") raw = err;
  else if (err && typeof err === "object" && "message" in err) raw = String((err as ErrorLike).message);
  else raw = (() => { try { return JSON.stringify(err); } catch { return String(err); } })();
  const code = err && typeof err === "object" && "code" in err ? ` [${String((err as ErrorLike).code)}]` : "";
  return scrubSecrets(raw + code).slice(0, max);
}

const SENSITIVE_KEY = /pass|secret|token|key|authorization|cookie|code|otp|file|content|body|html/i;

/** Keeps only short, non-sensitive primitive values of a context object. */
export function safeContext(ctx?: Record<string, unknown>): Record<string, string | number | boolean | null> | null {
  if (!ctx) return null;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(ctx)) {
    if (SENSITIVE_KEY.test(k)) continue;
    if (v === null || typeof v === "number" || typeof v === "boolean") out[k] = v as number | boolean | null;
    else if (typeof v === "string") out[k] = scrubSecrets(v).slice(0, 200);
  }
  return Object.keys(out).length ? out : null;
}

/** Same error, same fingerprint: numbers and ids are ignored so repeats group together. */
export function errorFingerprint(source: string, message: string): string {
  const normalized = message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "#")
    .replace(/\d+/g, "#")
    .slice(0, 200);
  let h = 5381;
  const s = `${source}|${normalized}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${source}:${(h >>> 0).toString(16)}`;
}

/**
 * For toasts in the browser: our own server messages are already Hebrew and are
 * shown as-is; anything else (raw database/storage/network errors in English)
 * is replaced with a clear Hebrew message.
 */
export function userMessage(err: unknown, fallback?: string): string {
  const raw = typeof err === "string" ? err : String((err as ErrorLike)?.message ?? "");
  if (/[\u0590-\u05FF]/.test(raw)) return raw;
  const friendly = friendlyMessage(typeof err === "string" ? { message: err } : err);
  return friendly === GENERIC_ERROR && fallback ? `${fallback}. ${GENERIC_ERROR}` : friendly;
}
