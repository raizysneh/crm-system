import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase client with the service key (bypasses RLS).
 *
 * Pass the verified caller's id as `actorId`: it travels to the database as the
 * "x-actor-id" header, and the audit triggers (migration_007) record it as the
 * person who made the change. The database trusts that header only from the
 * service role, so a browser cannot fake it.
 */
export function adminClient(actorId?: string | null) {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: actorId ? { "x-actor-id": actorId } : {} },
    }
  );
}
