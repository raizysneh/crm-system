"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/layout/Sidebar";
import FloatingTimer from "@/components/layout/FloatingTimer";
import QuickActionsButton from "@/components/layout/QuickActionsButton";
import BrandLoader from "@/components/ui/BrandLoader";
import { useAuthStore } from "@/store/authStore";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuthStore();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && !user) {
      router.push("/login");
    } else if (!isLoading && user?.role === "client") {
      // Client accounts belong in the customer portal, not the staff screens.
      router.replace("/portal");
    }
  }, [user, isLoading, router]);

  if (isLoading) {
    return <BrandLoader />;
  }

  if (!user || user.role === "client") return null;

  return (
    <div className="min-h-screen bg-[#F5F5F0]">
      <Sidebar />
      <FloatingTimer />
      {/* Only inside the signed-in area, never on the login page. */}
      <QuickActionsButton />
      <main className="mr-[220px] min-h-screen transition-all duration-300">
        {children}
      </main>
    </div>
  );
}
