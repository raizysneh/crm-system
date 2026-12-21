"use client";

import AppLayout from "@/components/layout/AppLayout";

// One shared layout for every signed-in page, so the sidebar, the floating timer
// and the auth gate stay mounted while moving between pages instead of being
// torn down and rebuilt on every navigation.
export default function SignedInLayout({ children }: { children: React.ReactNode }) {
  return <AppLayout>{children}</AppLayout>;
}
