"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";

// Landing page for the "forgot password" email link (login → handleForgotPassword
// sends users here). The Supabase client reads the recovery token from the URL
// and opens a short-lived session; the user then picks a new password.
export default function ResetPasswordPage() {
  const router = useRouter();
  const [ready, setReady] = useState<"checking" | "ok" | "invalid">("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === "PASSWORD_RECOVERY" || event === "INITIAL_SESSION" || event === "SIGNED_IN")) {
        setReady("ok");
      }
    });
    // If no session shows up shortly, the link is expired or was already used.
    const t = setTimeout(async () => {
      const { data: { session } } = await supabase.auth.getSession();
      setReady(session ? "ok" : "invalid");
    }, 1500);
    return () => { clearTimeout(t); subscription.unsubscribe(); };
  }, []);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) { toast.error("הסיסמה צריכה להכיל לפחות 6 תווים"); return; }
    if (password !== confirm) { toast.error("הסיסמאות אינן תואמות"); return; }
    setSaving(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (error) { toast.error(userMessage(error, "עדכון הסיסמה נכשל")); return; }
    toast.success("הסיסמה עודכנה בהצלחה");
    router.push("/dashboard");
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[#EEF3EF] to-[#DDE8E0] p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-[#E6E1D6] p-8">
        <div className="text-center mb-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="זינוק על" className="h-14 w-auto mx-auto mb-4" />
          <h1 className="text-xl font-bold text-[#24302A]">בחירת סיסמה חדשה</h1>
        </div>

        {ready === "checking" && <p className="text-center text-[#6B7268] text-sm">בודק את הקישור...</p>}

        {ready === "invalid" && (
          <div className="text-center space-y-4">
            <p className="text-[#6B7268] text-sm">הקישור פג תוקף או שכבר נעשה בו שימוש. אפשר לבקש קישור חדש ממסך הכניסה.</p>
            <Button type="button" onClick={() => router.push("/login")}>חזרה לכניסה</Button>
          </div>
        )}

        {ready === "ok" && (
          <form onSubmit={onSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="new-password">סיסמה חדשה</Label>
              <div className="relative">
                <Lock className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
                <Input id="new-password" type="password" autoComplete="new-password" className="pr-10"
                  value={password} onChange={e => setPassword(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password">אימות סיסמה</Label>
              <div className="relative">
                <Lock className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
                <Input id="confirm-password" type="password" autoComplete="new-password" className="pr-10"
                  value={confirm} onChange={e => setConfirm(e.target.value)} />
              </div>
            </div>
            <Button type="submit" className="w-full" loading={saving}>שמירת הסיסמה</Button>
          </form>
        )}
      </div>
    </div>
  );
}
