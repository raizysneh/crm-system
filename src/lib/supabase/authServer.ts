import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";

export interface AuthedUser {
  id: string;
  role: "admin" | "employee" | "client";
  can_delete_tasks: boolean;
  email: string;
  sessionId: string | null;
  twoFactorEnabled: boolean;
  /** 2FA is on and this login session has not entered the email code yet. */
  mfaPending: boolean;
}

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

// The token was already verified by auth.getUser(); this only reads its claims.
function sessionIdFromToken(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.session_id === "string" ? payload.session_id : null;
  } catch {
    return null;
  }
}

// Verifies the bearer token against Supabase Auth and looks up the caller's
// real role from the DB — never trust a role/user_id sent by the client.
// A session still waiting for its 2FA email code is treated as not signed in,
// unless the route opts in with allowMfaPending (the code send/verify routes).
export async function getAuthedUser(
  req: NextRequest,
  opts: { allowMfaPending?: boolean } = {}
): Promise<AuthedUser | null> {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) return null;

  const client = admin();
  const { data: authData, error: authError } = await client.auth.getUser(token);
  if (authError || !authData.user) return null;

  // select("*") so a column that a migration has not added yet doesn't break auth.
  const { data: profile, error: profileError } = await client
    .from("users")
    .select("*")
    .eq("id", authData.user.id)
    .single();
  if (profileError || !profile) return null;

  const sessionId = sessionIdFromToken(token);
  const twoFactorEnabled = !!profile.two_factor_enabled;
  let mfaPending = false;
  if (twoFactorEnabled) {
    if (!sessionId) {
      mfaPending = true;
    } else {
      const { data: verified } = await client
        .from("mfa_verified_sessions")
        .select("session_id")
        .eq("session_id", sessionId)
        .eq("user_id", profile.id)
        .maybeSingle();
      mfaPending = !verified;
    }
  }
  if (mfaPending && !opts.allowMfaPending) return null;

  return {
    id: profile.id,
    role: profile.role,
    can_delete_tasks: !!profile.can_delete_tasks,
    email: authData.user.email || profile.email,
    sessionId,
    twoFactorEnabled,
    mfaPending,
  };
}
