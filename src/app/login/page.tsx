"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, Lock, Mail, ShieldOff } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuthStore } from "@/store/authStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

// Fetches the user's profile and puts it in the store ourselves, synchronously
// before navigating — Providers.tsx's onAuthStateChange listener also does this,
// but relying on it alone races the redirect: the freshly-mounted /dashboard
// route can render before that async listener resolves and bounce back to
// /login (fixed by a manual refresh, since a fresh load waits properly).
async function loadUserIntoStore(userId: string) {
  const { data: profile } = await supabase.from("users").select("*").eq("id", userId).single();
  useAuthStore.getState().setUser(profile);
  return profile;
}

type Mode = "login" | "forgot" | "mfa-blocked";

const loginSchema = z.object({
  email: z.string().email("כתובת מייל לא תקינה"),
  password: z.string().min(1, "סיסמה נדרשת"),
});

type LoginForm = z.infer<typeof loginSchema>;

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("login");
  const [showPassword, setShowPassword]   = useState(false);
  const [isLoading,    setIsLoading]      = useState(false);
  const [forgotEmail,  setForgotEmail]    = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const [mfaEmail,     setMfaEmail]       = useState("");
  const [mfaPassword,  setMfaPassword]    = useState("");
  const [mfaRemoving,  setMfaRemoving]    = useState(false);

  const loginForm = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
  });

  /* ── Login ── */
  const onLogin = async (data: LoginForm) => {
    setIsLoading(true);
    try {
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });

      if (error) {
        toast.error(error.message.includes("Invalid login") ? "כתובת מייל או סיסמה שגויים" : error.message);
        return;
      }

      // MFA required: session is null even though no error
      if (!authData.session) {
        setMfaEmail(data.email);
        setMfaPassword(data.password);
        setMode("mfa-blocked");
        return;
      }

      await loadUserIntoStore(authData.session.user.id);
      router.push("/dashboard");
    } catch {
      toast.error("שגיאה בהתחברות, נסה שוב");
    } finally {
      setIsLoading(false);
    }
  };

  /* ── Remove phone MFA and retry login ── */
  const handleRemoveMfa = async () => {
    setMfaRemoving(true);
    try {
      const res = await fetch("/api/disable-mfa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: mfaEmail, password: mfaPassword }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "שגיאה בהסרת האימות");
        return;
      }

      // Retry login now that MFA is removed
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: mfaEmail,
        password: mfaPassword,
      });

      if (error || !authData.session) {
        toast.error("האימות הוסר — כעת נסי להתחבר שוב");
        setMode("login");
        return;
      }

      toast.success("האימות הוסר, מתחבר...");
      await loadUserIntoStore(authData.session.user.id);
      router.push("/dashboard");
    } catch {
      toast.error("שגיאה, נסי שוב");
    } finally {
      setMfaRemoving(false);
    }
  };

  /* ── Forgot password ── */
  const handleForgotPassword = async () => {
    if (!forgotEmail) { toast.error("הכנס כתובת מייל"); return; }
    setForgotLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(forgotEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      toast.success("קישור לאיפוס סיסמה נשלח למייל שלך");
      setMode("login");
    } catch {
      toast.error("שגיאה בשליחת המייל");
    } finally {
      setForgotLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[#EEF3EF] to-[#DDE8E0] p-4">
      <div className="w-full max-w-md">

        {/* Logo */}
        <div className="text-center mb-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="זינוק על" className="h-20 w-auto mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-[#24302A]">מערכת CRM</h1>
          <p className="text-[#6B7268] text-sm mt-1">ניהול לקוחות, משימות ועובדים</p>
        </div>

        <div className="bg-white rounded-2xl shadow-xl border border-[#E6E1D6] overflow-hidden">
          <div className="p-8">

            {/* ── LOGIN ── */}
            {mode === "login" && (
              <form onSubmit={loginForm.handleSubmit(onLogin)} className="space-y-5">
                <div className="space-y-1.5">
                  <Label htmlFor="email">כתובת מייל</Label>
                  <div className="relative">
                    <Mail className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
                    <Input id="email" type="email" placeholder="name@company.com"
                      className="pr-10" autoComplete="email" dir="ltr"
                      {...loginForm.register("email")} />
                  </div>
                  {loginForm.formState.errors.email && (
                    <p className="text-xs text-red-500">{loginForm.formState.errors.email.message}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="password">סיסמה</Label>
                  <div className="relative">
                    <Lock className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
                    <Input id="password" type={showPassword ? "text" : "password"}
                      placeholder="••••••••" className="pr-10 pl-10"
                      autoComplete="current-password" dir="ltr"
                      {...loginForm.register("password")} />
                    <button type="button" onClick={() => setShowPassword(p => !p)}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9A9F94] hover:text-[#6B7268]">
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {loginForm.formState.errors.password && (
                    <p className="text-xs text-red-500">{loginForm.formState.errors.password.message}</p>
                  )}
                </div>

                <div className="flex justify-end">
                  <button type="button" onClick={() => setMode("forgot")}
                    className="text-sm text-[#4F7A5F] hover:underline">
                    שכחתי סיסמה
                  </button>
                </div>

                <Button type="submit" className="w-full h-10" loading={isLoading}>
                  {isLoading ? "מתחבר..." : "התחבר"}
                </Button>

                <p className="text-xs text-[#9A9F94] text-center">
                  אין לך חשבון? פני למנהל המערכת כדי שייצור לך אחד.
                </p>
              </form>
            )}

            {/* ── MFA BLOCKED ── */}
            {mode === "mfa-blocked" && (
              <div className="space-y-5 text-center">
                <div className="w-14 h-14 bg-amber-50 rounded-full flex items-center justify-center mx-auto">
                  <ShieldOff className="h-7 w-7 text-amber-500" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[#24302A] mb-1">אימות דו-שלבי פעיל</h2>
                  <p className="text-sm text-[#6B7268]">
                    החשבון שלך מוגן באימות טלפוני (OTP).<br />
                    לחצי על הכפתור למטה להסרתו ולהתחברות ישירה במייל וסיסמה.
                  </p>
                </div>
                <Button onClick={handleRemoveMfa} loading={mfaRemoving} className="w-full h-10">
                  {mfaRemoving ? "מסיר אימות..." : "הסר אימות טלפוני והתחבר"}
                </Button>
                <button type="button" onClick={() => setMode("login")}
                  className="text-sm text-[#9A9F94] hover:text-[#6B7268]">
                  חזרה
                </button>
              </div>
            )}

            {/* ── FORGOT PASSWORD ── */}
            {mode === "forgot" && (
              <>
                <h2 className="text-xl font-semibold text-[#24302A] mb-2 text-center">איפוס סיסמה</h2>
                <p className="text-sm text-[#6B7268] text-center mb-6">
                  הכנס את כתובת המייל שלך ונשלח לך קישור לאיפוס
                </p>
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="forgot-email">כתובת מייל</Label>
                    <Input id="forgot-email" type="email" placeholder="name@company.com"
                      value={forgotEmail} onChange={e => setForgotEmail(e.target.value)} dir="ltr" />
                  </div>
                  <Button onClick={handleForgotPassword} className="w-full h-10" loading={forgotLoading}>
                    שלח קישור לאיפוס
                  </Button>
                  <button type="button" onClick={() => setMode("login")}
                    className="w-full text-sm text-[#6B7268] hover:text-[#24302A]">
                    חזרה להתחברות
                  </button>
                </div>
              </>
            )}

          </div>
        </div>

        <p className="text-center text-xs text-[#9A9F94] mt-6">
          מערכת CRM &copy; {new Date().getFullYear()}
        </p>
      </div>
    </div>
  );
}
