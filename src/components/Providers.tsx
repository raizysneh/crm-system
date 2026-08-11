"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30000, retry: 1 },
  },
});

export default function Providers({ children }: { children: React.ReactNode }) {
  const { setUser, setLoading } = useAuthStore();

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user) {
        const { data: profile } = await supabase
          .from("users")
          .select("*")
          .eq("id", session.user.id)
          .single();
        setUser(profile);
      } else {
        setUser(null);
      }
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      // TOKEN_REFRESHED fires automatically in the background (periodic silent
      // refresh, tab refocus) — the Supabase client already keeps itself current
      // for that, we don't need to do anything. Setting a brand-new user object
      // on every one of those was cascading into every page's `useEffect([user])`
      // re-firing and re-fetching its data, which read as the whole app randomly
      // "refreshing" every so often even mid-session.
      if (event === "TOKEN_REFRESHED") return;

      if (session?.user) {
        // AppLayout redirects to /login whenever (!isLoading && !user) — gate the
        // spinner only for an actual sign-in, not every event this listener sees.
        if (event === "SIGNED_IN") setLoading(true);
        const { data: profile } = await supabase
          .from("users")
          .select("*")
          .eq("id", session.user.id)
          .single();
        setUser(profile);
        if (event === "SIGNED_IN") setLoading(false);
      } else {
        setUser(null);
        setLoading(false);
      }
    });

    return () => subscription.unsubscribe();
  }, [setUser, setLoading]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}
