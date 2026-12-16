"use client";

// S18: password sign-in/signup, a magic link (email-only sign-in) and a password
// reset - all three coexist. The magic link and the reset land back on this app
// (the redirect URLs are registered in the Supabase auth URL config); the client
// picks the session up from the link automatically.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { authHashError } from "@/lib/authHash";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const err = authHashError(window.location.hash);
    if (err) setMsg(err);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const { data, error } =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    setBusy(false);
    if (error) return setMsg(error.message);
    if (data.session) router.replace("/");
    else setMsg("Check your email to confirm the account, then sign in.");
  }

  async function sendMagicLink() {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/`, shouldCreateUser: false },
    });
    setBusy(false);
    // Same words whether or not the address has an account (no email enumeration).
    setMsg(error ? "Could not send the link. Try again in a moment." : "If that address has an account, a link is on its way.");
  }

  async function sendResetLink() {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth/reset`,
    });
    setBusy(false);
    setMsg(error
      ? error.message
      : "Check your email - the link opens a page to set a new password.");
  }

  async function signInWithGoogle() {
    setBusy(true);
    setMsg(null);
    // OAuth goes through Supabase's Google provider; the session lands back
    // here via the registered callback (no email involved, no SMTP limit).
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/` },
    });
    if (error) {
      setBusy(false);
      setMsg("Google sign-in is not available yet. Use the password or a sign-in link.");
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <h1 className="text-lg font-semibold">🏈 NFL Inventory</h1>
        <div>
          <label className="label">Email</label>
          <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label">Password</label>
          <input className="input" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {msg && <p className="text-sm text-red-600">{msg}</p>}
        <button className="btn-primary w-full justify-center" disabled={busy}>
          {mode === "signin" ? "Sign in" : "Create account"}
        </button>
        <div className="flex flex-wrap justify-between gap-x-3 text-xs">
          <button type="button" className="tap text-zinc-500 hover:text-zinc-900" onClick={sendMagicLink} disabled={busy || !email}>
            Email me a sign-in link
          </button>
          <button type="button" className="tap text-zinc-500 hover:text-zinc-900" onClick={sendResetLink} disabled={busy || !email}>
            Forgot password?
          </button>
        </div>
        <div className="flex items-center gap-3 text-xs text-zinc-500">
          <span className="h-px flex-1 bg-zinc-200" /> or <span className="h-px flex-1 bg-zinc-200" />
        </div>
        <button type="button" onClick={signInWithGoogle} disabled={busy}
          className="btn-primary w-full justify-center bg-white border border-zinc-300 text-zinc-800 hover:bg-zinc-50">
          Continue with Google
        </button>
        <button type="button" className="tap w-full justify-center text-xs text-zinc-500 hover:text-zinc-900"
          onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>
          {mode === "signin" ? "First time? Create your account" : "Have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
