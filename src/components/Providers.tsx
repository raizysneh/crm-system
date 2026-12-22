"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";
import { User } from "@/types";
import { fetchProfileWithMfa } from "@/lib/supabase/profile";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30000, retry: 1 },
  },
});

// A session that still owes its 2FA email code counts as "no user": the app
// layout then sends it to /login, which shows the code screen.
async function fetchProfile(userId: string): Promise<User | null> {
  const { profile, mfaPending } = await fetchProfileWithMfa(userId);
  return mfaPending ? null : profile;
}

export default function Providers({ children }: { children: React.ReactNode }) {
  const { setUser, setLoading } = useAuthStore();

  useEffect(() => {
    // Restore the cached profile first (synchronous for localStorage), so the
    // INITIAL_SESSION check below can recognise the same user and skip the loader.
    useAuthStore.persist.rehydrate();

    // onAuthStateChange fires INITIAL_SESSION once on load, so no separate
    // getSession() call is needed (it used to fetch the profile twice).
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Silent background refresh: the client keeps itself current, nothing to do.
      if (event === "TOKEN_REFRESHED") return;

      if (!session?.user) {
        setUser(null);
        setLoading(false);
        return;
      }

      const authId = session.user.id;
      const current = useAuthStore.getState().user;
      const sameUser = current?.id === authId;

      // Supabase re-emits SIGNED_IN whenever the tab regains focus. For the user
      // we already have, that must not blank the screen with the loader (this was
      // the "it keeps loading" bug): show the app now and refresh quietly.
      if (sameUser) {
        setLoading(false);
        if (event === "INITIAL_SESSION" || event === "USER_UPDATED") {
          // Defer: Supabase must not be called inside this callback (deadlock).
          setTimeout(async () => {
            const { profile, mfaPending } = await fetchProfileWithMfa(authId);
            const latest = useAuthStore.getState().user;
            // Only replace the object when something changed, so pages that
            // depend on `user` don't re-fetch their data for nothing.
            if (mfaPending && latest?.id === authId) {
              setUser(null);
            } else if (profile && latest?.id === authId && JSON.stringify(profile) !== JSON.stringify(latest)) {
              setUser(profile);
            }
          }, 0);
        }
        return;
      }

      // A different (or first) user: keep the loader up until the profile arrives.
      setLoading(true);
      setTimeout(async () => {
        const profile = await fetchProfile(authId);
        setUser(profile);
        setLoading(false);
      }, 0);
    });

    return () => subscription.unsubscribe();
  }, [setUser, setLoading]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}
