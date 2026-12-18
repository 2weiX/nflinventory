"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { EbayDrafts, type DraftRow } from "./EbayDrafts";

const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

type Alert = { id: string; message: string; created_at: string };
type Conn = {
  connected: boolean; ebay_username?: string; ebay_user_id?: string; connected_at?: string;
  refresh_expires_at?: string | null; refresh_status?: "ok" | "soon" | "expired" | "unknown" | null; alerts?: Alert[];
};
type Drafts = { checked: number; dropped: string[]; live: string[]; failed: number };

export default function EbayPage() {
  const [conn, setConn] = useState<Conn | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "working" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [draftRows, setDraftRows] = useState<DraftRow[] | null>(null);
  const [draftsError, setDraftsError] = useState<string | null>(null);

  const loadDrafts = useCallback(async () => {
    try {
      const res = await fetch("/api/ebay/drafts", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error();
      setDraftRows((j as { drafts: DraftRow[] }).drafts ?? []);
      setDraftsError(null);
    } catch {
      setDraftsError("Could not read your drafts.");
    }
  }, []);

  useEffect(() => {
    // the callback redirects back with ?ebay=<result>: show it instead of failing silently
    const p = new URLSearchParams(window.location.search);
    const result = p.get("ebay");
    if (result && result !== "connected") setMessage(`The last connection attempt failed: ${result}`);
  }, []);

  const load = useCallback(async () => {
    setState("loading");
    void loadDrafts();
    try {
      const res = await fetch("/api/ebay/status", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      setConn(j as Conn);
      setState("idle");
      if ((j as Conn).connected) {
        // a draft deleted in Seller Hub must not linger here: re-check the local drafts against eBay
        const r = await fetch("/api/ebay/draft/refresh", { method: "POST", headers: await authHeader() }).catch(() => null);
        if (r?.ok) { setDrafts(await r.json()); void loadDrafts(); } // dead drafts were just dropped: show what is left
      }
    } catch {
      setState("error");
      setMessage("Could not read the connection state.");
    }
  }, [loadDrafts]);

  useEffect(() => { void load(); }, [load]);

  const connect = useCallback(async () => {
    setState("working");
    setMessage(null);
    const res = await fetch("/api/ebay/auth/start?return=/ebay", { headers: await authHeader() });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.url) window.location.href = j.url as string;
    else { setState("error"); setMessage(j.message ?? "Could not start the eBay connection."); }
  }, []);

  const importListings = useCallback(async () => {
    setState("working");
    setMessage(null);
    try {
      const res = await fetch("/api/ebay/import-listings", { method: "POST", headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        setState("idle");
        setMessage(`eBay import: ${j.imported} imported, ${j.linked} linked, ${j.skipped} skipped.${j.truncated ? " More offers exist than one run reads." : ""}${j.skipped ? ` ${(j.notes as string[]).slice(0, 3).join(" · ")}` : ""}`);
      } else { setState("error"); setMessage(j.message ?? "The eBay import failed."); }
    } catch {
      setState("error");
      setMessage("The eBay import failed.");
    }
  }, []);

  const dismiss = useCallback(async (id: string) => {
    await supabase.from("ebay_alerts").update({ resolved_at: new Date().toISOString() }).eq("id", id);
    setConn((c) => (c ? { ...c, alerts: (c.alerts ?? []).filter((a) => a.id !== id) } : c));
  }, []);

  const f = state === "loading" || state === "working";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-lg font-semibold">eBay connection</h1>
      <p className="text-sm text-zinc-500">
        The signed-in user connects its own eBay seller account. The grant is stored per user and
        is what the eBay MCP on the harness uses for that seller.
      </p>
      {(conn?.alerts ?? []).map((a) => (
        <div key={a.id} role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 space-y-2">
          <p className="font-semibold">Needs your attention · {new Date(a.created_at).toLocaleString()}</p>
          <p>{a.message}</p>
          <button className="btn" onClick={() => void dismiss(a.id)}>Dismiss</button>
        </div>
      ))}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 space-y-3">
        {conn?.connected ? (
          <>
            <p className="text-sm text-emerald-700">
              Connected as <span className="font-semibold">{conn.ebay_username ?? conn.ebay_user_id}</span>
              {conn.connected_at ? ` · since ${new Date(conn.connected_at).toLocaleDateString()}` : ""}
            </p>
            {conn.refresh_status === "soon" && conn.refresh_expires_at && (
              <p className="text-sm text-amber-700">
                The connection lapses on {new Date(conn.refresh_expires_at).toLocaleDateString()}. Reconnect before then.
              </p>
            )}
            {conn.refresh_status === "expired" && (
              <p className="text-sm text-red-700">The connection has lapsed. Reconnect to keep making drafts.</p>
            )}
            {drafts && drafts.dropped.length > 0 && (
              <p className="text-sm text-zinc-600">
                {drafts.dropped.length} draft{drafts.dropped.length === 1 ? " was" : "s were"} deleted in Seller Hub and removed here.
              </p>
            )}
            {drafts && drafts.failed > 0 && (
              <p className="text-sm text-amber-700">Could not check {drafts.failed} draft{drafts.failed === 1 ? "" : "s"} against eBay just now; they are unchanged.</p>
            )}
            <button className="btn-primary" disabled={f} onClick={importListings}>
              Import my eBay listings
            </button>
            <p className="text-xs text-zinc-500">
              Reads your offers from eBay (nothing is published or changed there) and adds them here.
              Running it again never creates duplicates.
            </p>
            <button className="btn" disabled={f} onClick={connect}>
              Reconnect (new consent)
            </button>
            <p className="text-xs text-zinc-500">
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
        {message && <p className={`text-sm ${state === "error" || !message.startsWith("eBay import:") ? "text-red-700" : "text-emerald-700"}`}>{message}</p>}
        {state === "error" && !message && <p className="text-sm text-red-700">eBay is not configured on the server (missing EBAY_* settings).</p>}
      </div>
      <EbayDrafts drafts={draftRows} error={draftsError} />
      <p className="text-xs text-zinc-500">
        The consent happens on ebay.com; this app only receives and stores the token, encrypted.
        Nothing here places orders or moves money.
      </p>
    </div>
  );
}
