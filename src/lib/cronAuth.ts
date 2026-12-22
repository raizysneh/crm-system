import "server-only";
import { timingSafeEqual } from "crypto";
import { NextRequest } from "next/server";

/**
 * Vercel Cron sends "Authorization: Bearer <CRON_SECRET>".
 * Without a configured secret every call is refused, so the job can never
 * be triggered by a stranger who finds the URL.
 */
export function isCronAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const got = Buffer.from(req.headers.get("authorization") || "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
