import { supabase } from "@/lib/supabase/client";
import { User } from "@/types";

/**
 * Loads the signed-in user's profile and whether this login session still owes
 * its 2FA email code. While mfaPending is true the user must not enter the app
 * (the database refuses their data anyway).
 */
export async function fetchProfileWithMfa(userId: string): Promise<{ profile: User | null; mfaPending: boolean }> {
  const { data } = await supabase.from("users").select("*").eq("id", userId).single();
  const profile = (data as User | null) ?? null;
  if (!profile?.two_factor_enabled) return { profile, mfaPending: false };
  const { data: ok, error } = await supabase.rpc("mfa_ok");
  return { profile, mfaPending: !!error || ok !== true };
}
