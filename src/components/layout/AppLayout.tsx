"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/layout/Sidebar";
import FloatingTimer from "@/components/layout/FloatingTimer";
import BrandLoader from "@/components/ui/BrandLoader";
import { useAuthStore } from "@/store/authStore";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuthStore();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && !user) {
      router.push("/login");
    }
  }, [user, isLoading, router]);

  if (isLoading) {
    return <BrandLoader />;
  }

  if (!user) return null;

  return (
    <div className="min-h-screen bg-[#F5F5F0]">
      <Sidebar />
      <FloatingTimer />
      <main className="mr-[220px] min-h-screen transition-all duration-300">
        {children}
      </main>
    </div>
  );
}
