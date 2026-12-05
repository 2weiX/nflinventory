"use client";

// S18: the password-reset landing page. The emailed link points here; the Supabase
// client detects the session from the URL on load (PKCE ?code= or the implicit
// #access_token), then updateUser sets the new password. An expired or already-used
// link leaves no session - updateUser says so in plain words.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { authHashError } from "@/lib/authHash";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const err = authHashError(window.location.hash);
    if (err) setMsg(err);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setMsg("The two passwords don't match.");
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setBusy(false);
      const expired = /session|expired|invalid/i.test(error.message);
      setMsg(expired
        ? "This link is expired or was already used. Request a new one from the login page."
        : error.message);
      return;
    }
    await supabase.auth.signOut({ scope: "others" }).catch(() => {}); // best effort: revoke other devices
    setBusy(false);
    setDone(true);
    setTimeout(() => router.replace("/"), 1500);
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <h1 className="text-lg font-semibold">Set a new password</h1>
        {done ? (
          <p className="text-sm text-emerald-600">
            Password set. Taking you to the inventory…
          </p>
        ) : (
          <>
            <div>
              <label className="label">New password</label>
              <input className="input" type="password" required minLength={8}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div>
              <label className="label">Repeat it</label>
              <input className="input" type="password" required minLength={8}
                value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
            {msg && <p className="text-sm text-red-600">{msg}</p>}
            <button className="btn-primary w-full justify-center" disabled={busy}>
              Set password
            </button>
          </>
        )}
      </form>
    </div>
  );
}
