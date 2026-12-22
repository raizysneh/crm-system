"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, Lock, Mail, ShieldCheck } from "lucide-react";
import { supabase, authHeader } from "@/lib/supabase/client";
import { fetchProfileWithMfa } from "@/lib/supabase/profile";
import { useAuthStore } from "@/store/authStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";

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

type Mode = "login" | "forgot" | "mfa-code";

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
  const [mfaCode,      setMfaCode]        = useState("");
  const [mfaVerifying, setMfaVerifying]   = useState(false);
  const [mfaSending,   setMfaSending]     = useState(false);

  /* ── 2FA: email a code for the current session ── */
  const sendMfaCode = async (quiet = false) => {
    setMfaSending(true);
    try {
      const res = await fetch("/api/mfa/send", { method: "POST", headers: await authHeader() });
      const json = await res.json().catch(() => ({}));
      if (res.status === 429 && quiet) return; // a code from a moment ago is still valid
      if (!res.ok) { toast.error(json.error || "שליחת הקוד נכשלה"); return; }
      toast.success("קוד אימות נשלח למייל");
    } finally {
      setMfaSending(false);
    }
  };

  // Came back to /login while the session still owes its code (e.g. after a refresh).
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const { profile, mfaPending } = await fetchProfileWithMfa(session.user.id);
      if (!mfaPending) return;
      setMfaEmail(profile?.email || session.user.email || "");
      setMode("mfa-code");
      sendMfaCode(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleVerifyMfa = async () => {
    const code = mfaCode.replace(/\D/g, "");
    if (code.length !== 6) { toast.error("יש להקליד קוד בן 6 ספרות"); return; }
    setMfaVerifying(true);
    try {
      const res = await fetch("/api/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ code }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error || "קוד שגוי"); return; }
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { setMode("login"); return; }
      await loadUserIntoStore(session.user.id);
      router.push("/dashboard");
    } catch {
      toast.error("שגיאה באימות, נסו שוב");
    } finally {
      setMfaVerifying(false);
    }
  };

  const cancelMfa = async () => {
    await supabase.auth.signOut();
    setMfaCode("");
    setMode("login");
  };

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
        toast.error(error.message.includes("Invalid login") ? "כתובת מייל או סיסמה שגויים" : userMessage(error));
        return;
      }

      if (!authData.session) {
        toast.error("שגיאה בהתחברות, נסה שוב");
        return;
      }

      // Two-factor by email: password was right, now the emailed code is needed.
      const { profile, mfaPending } = await fetchProfileWithMfa(authData.session.user.id);
      if (mfaPending) {
        setMfaEmail(profile?.email || data.email);
        setMfaCode("");
        setMode("mfa-code");
        await sendMfaCode();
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

            {/* ── 2FA EMAIL CODE ── */}
            {mode === "mfa-code" && (
              <form onSubmit={e => { e.preventDefault(); handleVerifyMfa(); }} className="space-y-5 text-center">
                <div className="w-14 h-14 bg-[#E1EBE4] rounded-full flex items-center justify-center mx-auto">
                  <ShieldCheck className="h-7 w-7 text-[#4F7A5F]" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[#24302A] mb-1">אימות דו-שלבי</h2>
                  <p className="text-sm text-[#6B7268]">
                    שלחנו קוד בן 6 ספרות אל<br />
                    <span className="font-medium text-[#24302A]" dir="ltr">{mfaEmail}</span>
                  </p>
                </div>
                <Input value={mfaCode} onChange={e => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric" autoComplete="one-time-code" placeholder="000000" dir="ltr" autoFocus
                  className="text-center text-2xl tracking-[0.5em] h-12" />
                <Button type="submit" loading={mfaVerifying} className="w-full h-10">
                  {mfaVerifying ? "מאמת..." : "אמת והיכנס"}
                </Button>
                <div className="flex justify-between text-sm">
                  <button type="button" onClick={() => sendMfaCode()} disabled={mfaSending}
                    className="text-[#4F7A5F] hover:underline disabled:opacity-50">
                    {mfaSending ? "שולח..." : "שלח קוד חדש"}
                  </button>
                  <button type="button" onClick={cancelMfa} className="text-[#9A9F94] hover:text-[#6B7268]">
                    חזרה
                  </button>
                </div>
              </form>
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
