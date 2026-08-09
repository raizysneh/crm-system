import { create } from "zustand";

// Shared so other fixed-position UI (e.g. the quick-actions button) can sit
// right next to the sidebar and follow it when it collapses/expands.
interface SidebarStore {
  collapsed: boolean;
  setCollapsed: (v: boolean) => void;
}

export const useSidebarStore = create<SidebarStore>((set) => ({
  collapsed: false,
  setCollapsed: (v) => set({ collapsed: v }),
}));
