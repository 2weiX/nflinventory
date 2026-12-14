"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

type Conn = { connected: boolean; ebay_username?: string; ebay_user_id?: string; connected_at?: string; expires_in_days?: number | null };

export default function EbayPage() {
  const [conn, setConn] = useState<Conn | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "working" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    // the callback redirects back with ?ebay=<result>: show it instead of failing silently
    const p = new URLSearchParams(window.location.search);
    const result = p.get("ebay");
    if (result && result !== "connected") setMessage(`The last connection attempt failed: ${result}`);
  }, []);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetch("/api/ebay/status", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      setConn(j as Conn);
      setState("idle");
    } catch {
      setState("error");
      setMessage("Could not read the connection state.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const connect = useCallback(async () => {
    setState("working");
    setMessage(null);
    const res = await fetch("/api/ebay/auth/start?return=/ebay", { headers: await authHeader() });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.url) window.location.href = j.url as string;
    else { setState("error"); setMessage(j.message ?? "Could not start the eBay connection."); }
  }, []);

  const f = state === "loading" || state === "working";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-lg font-semibold">eBay connection</h1>
      <p className="text-sm text-zinc-500">
        The signed-in user connects its own eBay seller account. The grant is stored per user and
        is what the eBay MCP on the harness uses for that seller.
      </p>
      <div className="rounded-lg border border-zinc-200 bg-white p-4 space-y-3">
        {conn?.connected ? (
          <>
            <p className="text-sm text-emerald-700">
              Connected as <span className="font-semibold">{conn.ebay_username ?? conn.ebay_user_id}</span>
              {conn.connected_at ? ` · grant valid until ${new Date(conn.connected_at).toLocaleDateString()}` : ""}
            </p>
            {conn.expires_in_days != null && conn.expires_in_days < 30 && (
              <p className="text-sm text-amber-700">
                {conn.expires_in_days < 0
                  ? "The eBay grant has expired. Reconnect now."
                  : `The eBay grant expires in ${conn.expires_in_days} day(s). Reconnect before then.`}
              </p>
            )}
            <button className="btn" disabled={f} onClick={connect}>
              Reconnect (new consent)
            </button>
            <p className="text-xs text-zinc-400">
              Reconnecting replaces the stored grant. Use it when eBay expires the token or when the
              scopes need to change.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-zinc-600">Not connected.</p>
            <button className="btn-primary w-full justify-center" disabled={f} onClick={connect}>
              Connect with eBay
            </button>
          </>
        )}
        {message && <p className="text-sm text-red-700">{message}</p>}
        {state === "error" && !message && <p className="text-sm text-red-700">eBay is not configured on the server (missing EBAY_* settings).</p>}
      </div>
      <p className="text-xs text-zinc-400">
        The consent happens on ebay.com; this app only receives and stores the token, encrypted.
        Nothing here places orders or moves money.
      </p>
    </div>
  );
}
