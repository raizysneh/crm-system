import { create } from "zustand";
import { persist } from "zustand/middleware";
import { User } from "@/types";

interface AuthStore {
  user: User | null;
  isLoading: boolean;
  setUser: (user: User | null) => void;
  setLoading: (loading: boolean) => void;
}

// The signed-in user's profile is kept in localStorage so a page refresh can show
// the app right away, while Providers re-checks the session and refreshes the
// profile in the background. isLoading is never persisted: every page load starts
// gated until the session has been confirmed.
export const useAuthStore = create<AuthStore>()(
  persist(
    (set) => ({
      user: null,
      isLoading: true,
      setUser: (user) => set({ user }),
      setLoading: (isLoading) => set({ isLoading }),
    }),
    {
      name: "crm-auth-user",
      partialize: (state) => ({ user: state.user }),
      // Rehydrated by Providers after mount, so the first client render matches
      // the server render (user = null) and nothing hydrates with mismatched markup.
      skipHydration: true,
    }
  )
);
