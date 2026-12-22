import { createHmac, timingSafeEqual } from "crypto";

export const MFA_CODE_TTL_MS = 10 * 60 * 1000;   // a code is valid for 10 minutes
export const MFA_RESEND_WAIT_MS = 60 * 1000;     // at most one email a minute
export const MFA_MAX_ATTEMPTS = 5;               // then a new code is needed

// Codes are stored only as a keyed hash, bound to the login session.
export function hashMfaCode(sessionId: string, code: string): string {
  return createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY!)
    .update(`${sessionId}:${code}`)
    .digest("hex");
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
