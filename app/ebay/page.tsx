"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

const authHeader = async () => ({ authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}` });

type Conn = { connected: boolean; ebay_username?: string; ebay_user_id?: string; connected_at?: string };

type Offer = {
  offer_id: string;
  sku: string | null;
  status: string;
  price: string | null;
  currency: string | null;
  title: string | null;
};

const UNPUBLISHED = new Set(["UNPUBLISHED", "DRAFT"]);
const statusStyle = (s: string) => (UNPUBLISHED.has(s) ? "bg-amber-100 text-amber-800" : s === "PUBLISHED" ? "bg-sky-100 text-sky-800" : "bg-zinc-200 text-zinc-700");

export default function EbayPage() {
  const [conn, setConn] = useState<Conn | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "working" | "error">("loading");
  const [message, setMessage] = useState<string | null>(null);

  // 'Drafts on eBay': every unpublished draft offer of the connected seller, read-only through
  // the eBay MCP. Publishing happens from the card's draft flow — never from this page.
  const [drafts, setDrafts] = useState<{ seller: string; total: number; offers: Offer[] } | null>(null);
  const [draftsState, setDraftsState] = useState<"idle" | "loading" | "error">("idle");
  const [draftsMessage, setDraftsMessage] = useState<string | null>(null);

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

  const loadDrafts = useCallback(async () => {
    setDraftsState("loading");
    setDraftsMessage(null);
    try {
      const res = await fetch("/api/ebay/drafts", { headers: await authHeader() });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDrafts(null);
        setDraftsMessage((j as { message?: string }).message ?? "Could not read the eBay drafts.");
        setDraftsState("error");
        return;
      }
      setDrafts(j as { seller: string; total: number; offers: Offer[] });
      setDraftsState("idle");
    } catch {
      setDraftsMessage("Could not read the eBay drafts.");
      setDraftsState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (conn?.connected) void loadDrafts();
  }, [conn?.connected, loadDrafts]);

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
              {conn.connected_at ? ` · since ${new Date(conn.connected_at).toLocaleDateString()}` : ""}
            </p>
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

      {conn?.connected && (
        <section className="rounded-lg border border-zinc-200 bg-white p-4 space-y-3" aria-label="Drafts on eBay">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Drafts on eBay</h2>
            <button className="btn" disabled={draftsState === "loading"} onClick={() => void loadDrafts()}>
              {draftsState === "loading" ? "Loading…" : "Refresh"}
            </button>
          </div>
          <p className="text-xs text-zinc-400">
            Every unpublished draft offer on the connected seller. Publishing happens from the
            card&apos;s draft flow — this list is read-only.
          </p>
          {draftsMessage && <p className="text-sm text-red-700">{draftsMessage}</p>}
          {drafts && drafts.offers.length === 0 && (
            <p className="text-sm text-zinc-600">No drafts on eBay yet. Draft a card from its page first.</p>
          )}
          {drafts && drafts.offers.length > 0 && (
            <ul className="divide-y divide-zinc-100">
              {drafts.offers.map((o) => (
                <li key={o.offer_id} className="py-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-sm font-medium">{o.title ?? (o.sku ? `SKU ${o.sku}` : `Offer ${o.offer_id}`)}</span>
                  <span className={`text-xs px-1.5 py-0.5 rounded ${statusStyle(o.status)}`}>{o.status}</span>
                  <span className="text-sm text-zinc-700 ml-auto">
                    {o.price !== null ? `${o.price}${o.currency ? ` ${o.currency}` : ""}` : "— no price —"}
                  </span>
                  <span className="w-full text-xs text-zinc-400">offer {o.offer_id}</span>
                </li>
              ))}
            </ul>
          )}
          {drafts && (
            <p className="text-xs text-zinc-400">
              {drafts.total} offer{drafts.total === 1 ? "" : "s"} for {drafts.seller}.
            </p>
          )}
        </section>
      )}

      <p className="text-xs text-zinc-400">
        The consent happens on ebay.com; this app only receives and stores the token, encrypted.
        Nothing here places orders or moves money.
      </p>
    </div>
  );
}
